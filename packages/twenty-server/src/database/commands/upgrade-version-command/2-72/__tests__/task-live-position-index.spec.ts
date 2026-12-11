import { STANDARD_OBJECTS } from 'twenty-shared/metadata';
import { IndexType } from 'twenty-shared/types';

import { TASK_LIVE_POSITION_INDEX } from 'src/database/commands/upgrade-version-command/2-72/constants/task-live-position-index.constant';
import { computeTwentyStandardApplicationAllFlatEntityMaps } from 'src/engine/workspace-manager/twenty-standard-application/utils/twenty-standard-application-all-flat-entity-maps.constant';

const WORKSPACE_ID = '20202020-1111-4111-8111-111111111111';
const TWENTY_STANDARD_APPLICATION_ID = '20202020-2222-4222-8222-222222222222';
const NOW = '2024-01-01T00:00:00.000Z';

describe('task live position index wiring', () => {
  it('matches the standard task builder output', () => {
    const { allFlatEntityMaps } =
      computeTwentyStandardApplicationAllFlatEntityMaps({
        now: NOW,
        workspaceId: WORKSPACE_ID,
        twentyStandardApplicationId: TWENTY_STANDARD_APPLICATION_ID,
      });

    const indexMetadata =
      allFlatEntityMaps.flatIndexMaps.byUniversalIdentifier[
        TASK_LIVE_POSITION_INDEX.indexUniversalIdentifier
      ];

    expect(indexMetadata).toMatchObject({
      isUnique: false,
      indexType: IndexType.BTREE,
      indexWhereClause: TASK_LIVE_POSITION_INDEX.indexWhereClause,
    });
    expect(indexMetadata?.universalFlatIndexFieldMetadatas).toMatchObject([
      {
        fieldMetadataUniversalIdentifier:
          STANDARD_OBJECTS.task.fields.position.universalIdentifier,
      },
    ]);
  });

  it('uses the standard task identifiers', () => {
    expect(TASK_LIVE_POSITION_INDEX.objectUniversalIdentifier).toBe(
      STANDARD_OBJECTS.task.universalIdentifier,
    );
    expect(TASK_LIVE_POSITION_INDEX.fieldUniversalIdentifiers).toEqual([
      STANDARD_OBJECTS.task.fields.position.universalIdentifier,
    ]);
    expect(TASK_LIVE_POSITION_INDEX.indexUniversalIdentifier).toBe(
      STANDARD_OBJECTS.task.indexes.livePositionIndex.universalIdentifier,
    );
  });
});
