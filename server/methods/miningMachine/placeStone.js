import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';

import { dbCompanyStones, stoneTypeList, stoneDisplayName } from '/db/dbCompanyStones';
import { dbSeason } from '/db/dbSeason';
import { limitMethod } from '/server/imports/utils/rateLimit';
import { debug } from '/server/imports/utils/debug';
import { resourceManager } from '/server/imports/threading/resourceManager';
import { USER_ARCHIVE_LOCK_ID } from '/server/imports/threading/userArchiveLock';

Meteor.methods({
  placeStone({ companyId, stoneType }) {
    check(this.userId, String);
    check(companyId, String);
    check(stoneType, new Match.OneOf(...stoneTypeList));
    placeStone({ userId: this.userId, companyId, stoneType });

    return true;
  }
});

export function placeStone({ userId, companyId, stoneType }, resourceLocked = false) {
  debug.log('placeStone', { userId, companyId, stoneType });

  const { miningMachineOperationTime } = Meteor.settings.public;

  const currentSeason = dbSeason.findOne({}, { sort: { beginDate: -1 } });

  if (currentSeason.endDate.getTime() - Date.now() <= miningMachineOperationTime) {
    throw new Meteor.Error(403, '現在是挖礦機運轉時間，無法放石！');
  }

  const user = Meteor.users.findOne({ _id: userId });
  if (! user) {
    throw new Meteor.Error(404, `找不到識別碼為 ${userId} 的使用者！`);
  }

  if (dbCompanyStones.find({ userId, companyId }).count() > 0) {
    throw new Meteor.Error(403, '您已經在同一家公司投入過石頭了！');
  }

  const availableStones = user.profile.stones[stoneType] || 0;
  if (availableStones < 1) {
    throw new Meteor.Error(403, `${stoneDisplayName(stoneType)}的數量不足！`);
  }

  if (! resourceLocked) {
    resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID, `company${companyId}`, `user${userId}`]);
    // 先鎖定資源，再重新跑一次 function 進行運算
    resourceManager.request('placeStone', [`company${companyId}`, `user${userId}`], (release) => {
      placeStone({ userId, companyId, stoneType }, true);
      release();
    });

    return;
  }

  resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID]);

  // 兩個集合無法使用交易（單機 MongoDB）：先建立放置紀錄，再以 $gte: 1 條件扣除石頭；
  // 扣除失敗（石頭不足、使用者消失、寫入例外）時移除剛建立的紀錄，確保石頭不會憑空消失或憑空產生。
  const companyStoneId = dbCompanyStones.insert({ userId, companyId, stoneType, placedAt: new Date() });

  const incFields = { [`profile.stones.${stoneType}`]: -1 };
  if (stoneType === 'saint') {
    incFields['profile.syncVersion'] = 1;
  }

  let updatedCount = 0;
  try {
    updatedCount = Meteor.users.update({
      _id: userId,
      [`profile.stones.${stoneType}`]: { $gte: 1 }
    }, { $inc: incFields });
  }
  catch (err) {
    dbCompanyStones.remove(companyStoneId);
    throw err;
  }

  if (! updatedCount) {
    dbCompanyStones.remove(companyStoneId);
    throw new Meteor.Error(403, `${stoneDisplayName(stoneType)}的數量不足，或找不到識別碼為 ${userId} 的使用者！`);
  }
}

limitMethod('placeStone');
