import { Command } from 'nest-commander';
import { IndexType } from 'twenty-shared/types';
import { isDefined } from 'twenty-shared/utils';
import { DataSource } from 'typeorm';

import { ProvisionedWorkspaceCommandRunner } from 'src/database/commands/command-runners/provisioned-workspace.command-runner';
import { WorkspaceIteratorService } from 'src/database/commands/command-runners/workspace-iterator.service';
import { type RunOnWorkspaceArgs } from 'src/database/commands/command-runners/workspace.command-runner';
import { TASK_LIVE_POSITION_INDEX } from 'src/database/commands/upgrade-version-command/2-72/constants/task-live-position-index.constant';
import { ApplicationService } from 'src/engine/core-modules/application/application.service';
import { RegisteredWorkspaceCommand } from 'src/engine/core-modules/upgrade/decorators/registered-workspace-command.decorator';
import { findFlatEntityByUniversalIdentifier } from 'src/engine/metadata-modules/flat-entity/utils/find-flat-entity-by-universal-identifier.util';
import { type FlatFieldMetadata } from 'src/engine/metadata-modules/flat-field-metadata/types/flat-field-metadata.type';
import { type FlatObjectMetadata } from 'src/engine/metadata-modules/flat-object-metadata/types/flat-object-metadata.type';
import { generateFlatIndexMetadataWithNameOrThrow } from 'src/engine/metadata-modules/index-metadata/utils/generate-flat-index.util';
import {
  WorkspaceSchemaManagerException,
  WorkspaceSchemaManagerExceptionCode,
} from 'src/engine/twenty-orm/workspace-schema-manager/exceptions/workspace-schema-manager.exception';
import { WorkspaceSchemaManagerService } from 'src/engine/twenty-orm/workspace-schema-manager/workspace-schema-manager.service';
import { WorkspaceCacheService } from 'src/engine/workspace-cache/services/workspace-cache.service';
import { TWENTY_STANDARD_APPLICATION } from 'src/engine/workspace-manager/twenty-standard-application/constants/twenty-standard-applications';
import { getWorkspaceSchemaContextForMigration } from 'src/engine/workspace-manager/workspace-migration/workspace-migration-runner/utils/get-workspace-schema-context-for-migration.util';
import { WorkspaceMigrationValidateBuildAndRunService } from 'src/engine/workspace-manager/workspace-migration/services/workspace-migration-validate-build-and-run-service';

const {
  objectUniversalIdentifier,
  indexUniversalIdentifier,
  fieldUniversalIdentifiers,
  indexWhereClause,
} = TASK_LIVE_POSITION_INDEX;

@RegisteredWorkspaceCommand('2.72.0', 1797011000000)
@Command({
  name: 'upgrade:2-72:backfill-task-live-position-index',
  description:
    'Create the standard partial (position) index on task for existing workspaces. The index is created with CONCURRENTLY so writes are not blocked.',
})
export class BackfillTaskLivePositionIndexCommand extends ProvisionedWorkspaceCommandRunner {
  constructor(
    protected readonly workspaceIteratorService: WorkspaceIteratorService,
    private readonly applicationService: ApplicationService,
    private readonly workspaceCacheService: WorkspaceCacheService,
    private readonly workspaceMigrationValidateBuildAndRunService: WorkspaceMigrationValidateBuildAndRunService,
    private readonly workspaceSchemaManagerService: WorkspaceSchemaManagerService,
  ) {
    super(workspaceIteratorService);
  }

  override async runOnWorkspace({
    workspaceId,
    dataSource,
    options,
  }: RunOnWorkspaceArgs): Promise<void> {
    const isDryRun = options.dryRun ?? false;

    if (!isDefined(dataSource)) {
      this.logger.log(`No data source for workspace ${workspaceId}, skipping`);

      return;
    }

    const { flatObjectMetadataMaps, flatFieldMetadataMaps, flatIndexMaps } =
      await this.workspaceCacheService.getOrRecompute(workspaceId, [
        'flatObjectMetadataMaps',
        'flatFieldMetadataMaps',
        'flatIndexMaps',
      ]);

    if (
      isDefined(flatIndexMaps.byUniversalIdentifier[indexUniversalIdentifier])
    ) {
      this.logger.log(
        `task live position index already present for workspace ${workspaceId}, skipping`,
      );

      return;
    }

    const taskFlatObjectMetadata =
      findFlatEntityByUniversalIdentifier<FlatObjectMetadata>({
        flatEntityMaps: flatObjectMetadataMaps,
        universalIdentifier: objectUniversalIdentifier,
      });

    if (!isDefined(taskFlatObjectMetadata)) {
      this.logger.log(
        `task object not found for workspace ${workspaceId}, skipping`,
      );

      return;
    }

    const indexFlatFieldMetadatas = fieldUniversalIdentifiers
      .map((fieldUniversalIdentifier) =>
        findFlatEntityByUniversalIdentifier<FlatFieldMetadata>({
          flatEntityMaps: flatFieldMetadataMaps,
          universalIdentifier: fieldUniversalIdentifier,
        }),
      )
      .filter(isDefined);

    if (indexFlatFieldMetadatas.length !== fieldUniversalIdentifiers.length) {
      this.logger.log(
        `task position field not found for workspace ${workspaceId}, skipping`,
      );

      return;
    }

    const now = new Date().toISOString();

    const universalFlatIndexMetadata = generateFlatIndexMetadataWithNameOrThrow(
      {
        flatObjectMetadata: taskFlatObjectMetadata,
        objectFlatFieldMetadatas: indexFlatFieldMetadatas,
        flatIndex: {
          createdAt: now,
          updatedAt: now,
          universalIdentifier: indexUniversalIdentifier,
          applicationUniversalIdentifier:
            TWENTY_STANDARD_APPLICATION.universalIdentifier,
          objectMetadataUniversalIdentifier:
            taskFlatObjectMetadata.universalIdentifier,
          indexType: IndexType.BTREE,
          indexWhereClause,
          isCustom: false,
          isUnique: false,
          isSystemSideEffect: true,
          universalFlatIndexFieldMetadatas: indexFlatFieldMetadatas.map(
            (flatFieldMetadata, order) => ({
              createdAt: now,
              updatedAt: now,
              indexMetadataUniversalIdentifier: indexUniversalIdentifier,
              fieldMetadataUniversalIdentifier:
                flatFieldMetadata.universalIdentifier,
              order,
              subFieldName: null,
            }),
          ),
        },
      },
    );

    this.logger.log(
      `${isDryRun ? '[DRY RUN] ' : ''}Creating index ${universalFlatIndexMetadata.name} on task for workspace ${workspaceId}`,
    );

    if (isDryRun) {
      return;
    }

    const { schemaName, tableName } = getWorkspaceSchemaContextForMigration({
      workspaceId,
      objectMetadata: taskFlatObjectMetadata,
    });

    if (dataSource.options.type !== 'postgres') {
      throw new WorkspaceSchemaManagerException(
        `Concurrent index builds need a postgres datasource, got ${dataSource.options.type}`,
        WorkspaceSchemaManagerExceptionCode.INTERNAL_SERVER_ERROR,
      );
    }

    // Dedicated connection without timeouts: the pool's query/statement timeouts
    // would abort a concurrent build on a big table and leave an INVALID index
    const indexBuildDataSource = await new DataSource({
      ...dataSource.options,
      entities: [],
      migrations: [],
      subscribers: [],
      poolSize: 1,
      extra: {
        ...dataSource.options.extra,
        query_timeout: undefined,
        statement_timeout: undefined,
      },
    }).initialize();

    try {
      const queryRunner = indexBuildDataSource.createQueryRunner();

      try {
        await queryRunner.connect();

        const invalidIndexes: { name: string }[] = await queryRunner.query(
          `SELECT c.relname AS name
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2 AND NOT i.indisvalid`,
          [schemaName, universalFlatIndexMetadata.name],
        );

        for (const { name } of invalidIndexes) {
          await this.workspaceSchemaManagerService.indexManager.dropIndex({
            queryRunner,
            schemaName,
            indexName: name,
            concurrently: true,
          });

          this.logger.warn(
            `Dropped invalid index ${name} left by an interrupted build in workspace ${workspaceId}, recreating it`,
          );
        }

        await this.workspaceSchemaManagerService.indexManager.createIndex({
          queryRunner,
          schemaName,
          tableName,
          index: {
            name: universalFlatIndexMetadata.name,
            columns: indexFlatFieldMetadatas.map(({ name }) => name),
            isUnique: false,
            type: IndexType.BTREE,
            where: indexWhereClause,
          },
          concurrently: true,
        });
      } finally {
        await queryRunner.release();
      }
    } finally {
      await indexBuildDataSource.destroy();
    }

    const { twentyStandardFlatApplication } =
      await this.applicationService.findWorkspaceTwentyStandardAndCustomApplicationOrThrow(
        { workspaceId },
      );

    const result =
      await this.workspaceMigrationValidateBuildAndRunService.validateBuildAndRunLegacyWorkspaceMigration(
        {
          shouldDeferActions: false,
          isSystemBuild: true,
          allFlatEntityOperationByMetadataName: {
            index: {
              flatEntityToCreate: [universalFlatIndexMetadata],
              flatEntityToDelete: [],
              flatEntityToUpdate: [],
            },
          },
          workspaceId,
          applicationUniversalIdentifier:
            twentyStandardFlatApplication.universalIdentifier,
        },
      );

    if (result.status === 'fail') {
      throw new Error(
        `Failed to persist the task live position index metadata for workspace ${workspaceId}: ${JSON.stringify(result, null, 2)}`,
      );
    }

    this.logger.log(
      `Created index ${universalFlatIndexMetadata.name} on task for workspace ${workspaceId}`,
    );
  }
}
