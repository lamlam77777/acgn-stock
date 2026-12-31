import { Meteor } from 'meteor/meteor';
import { check } from 'meteor/check';

import { dbCompanyStones } from '/db/dbCompanyStones';
import { dbSeason } from '/db/dbSeason';
import { limitMethod } from '/server/imports/utils/rateLimit';
import { debug } from '/server/imports/utils/debug';
import { resourceManager } from '/server/imports/threading/resourceManager';
import { USER_ARCHIVE_LOCK_ID } from '/server/imports/threading/userArchiveLock';

Meteor.methods({
  retrieveStone({ companyId }) {
    check(this.userId, String);
    check(companyId, String);
    retrieveStone({ userId: this.userId, companyId });

    return true;
  }
});

export function retrieveStone({ userId, companyId }, resourceLocked = false) {
  debug.log('retrieveStone', { userId, companyId });

  const { miningMachineOperationTime } = Meteor.settings.public;

  const currentSeason = dbSeason.findOne({}, { sort: { beginDate: -1 } });

  if (currentSeason.endDate.getTime() - Date.now() <= miningMachineOperationTime) {
    throw new Meteor.Error(403, '現在是挖礦機運轉時間，無法放石！');
  }

  const user = Meteor.users.findOne({ _id: userId });
  if (! user) {
    throw new Meteor.Error(404, `找不到識別碼為 ${userId} 的使用者！`);
  }

  const companyStoneData = dbCompanyStones.findOne({ userId, companyId });
  if (! companyStoneData) {
    throw new Meteor.Error(403, '您並未在此公司放置石頭！');
  }

  if (! resourceLocked) {
    resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID, `company${companyId}`, `user${userId}`]);
    // 先鎖定資源，再重新跑一次 function 進行運算
    resourceManager.request('placeStone', [`company${companyId}`, `user${userId}`], (release) => {
      retrieveStone({ userId, companyId }, true);
      release();
    });

    return;
  }

  resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID]);

  const { _id: companyStoneId, stoneType } = companyStoneData;

  // 兩個集合無法使用交易（單機 MongoDB）：先移除放置紀錄並確認確實移除了一筆（避免重複領回），
  // 再歸還石頭；歸還失敗（使用者消失、寫入例外）時還原放置紀錄，確保石頭不會憑空消失或憑空產生。
  const removedCount = dbCompanyStones.remove({ _id: companyStoneId, userId, companyId });
  if (! removedCount) {
    throw new Meteor.Error(403, '您並未在此公司放置石頭！');
  }

  const incFields = { [`profile.stones.${stoneType}`]: 1 };
  if (stoneType === 'saint') {
    incFields['profile.syncVersion'] = 1;
  }

  let updatedCount = 0;
  try {
    updatedCount = Meteor.users.update(userId, { $inc: incFields });
  }
  catch (err) {
    dbCompanyStones.insert(companyStoneData);
    throw err;
  }

  if (! updatedCount) {
    dbCompanyStones.insert(companyStoneData);
    throw new Meteor.Error(404, `找不到識別碼為 ${userId} 的使用者！`);
  }
}

limitMethod('retrieveStone');
