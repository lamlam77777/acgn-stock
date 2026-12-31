import { Meteor } from 'meteor/meteor';
import { check } from 'meteor/check';

import { dbCompanyStones } from '/db/dbCompanyStones';
import { dbSeason } from '/db/dbSeason';
import { limitMethod } from '/server/imports/utils/rateLimit';
import { debug } from '/server/imports/utils/debug';
import { resourceManager } from '/server/imports/threading/resourceManager';
import { USER_ARCHIVE_LOCK_ID } from '/server/imports/threading/userArchiveLock';
import {
  buildStoneOpId,
  applyStoneDelta,
  revertStoneDelta,
  clearStoneOp,
  ensureCompanyStoneRemoved
} from '/server/imports/utils/stoneOperations';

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

  // 單機 MongoDB 無跨集合交易：先以單一原子 update 歸還石頭並寫入操作標記（標記以放置紀錄 _id 為鍵，重複執行不會重複歸還），
  // 再移除放置紀錄；即使資料庫已提交但用戶端收到例外，也能以標記與紀錄是否存在判斷實際狀態，所有步驟皆可冪等重試。
  const opId = buildStoneOpId('retrieve', companyStoneId);
  const stoneOp = { userId, opId, stoneType, delta: 1 };

  if (! applyStoneDelta(stoneOp)) {
    throw new Meteor.Error(404, `找不到識別碼為 ${userId} 的使用者！`);
  }

  // 若無法確認紀錄是否已移除，會拋出例外並保留操作標記（不扣回），重試時會因標記而不重複歸還
  const removed = ensureCompanyStoneRemoved(companyStoneId);
  if (! removed) {
    revertStoneDelta(stoneOp);
    throw new Meteor.Error(500, '領回石頭失敗，請稍後再試！');
  }

  clearStoneOp(userId, opId);
}

limitMethod('retrieveStone');
