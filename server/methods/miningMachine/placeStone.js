import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { check, Match } from 'meteor/check';

import { dbCompanyStones, stoneTypeList, stoneDisplayName } from '/db/dbCompanyStones';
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
  ensureCompanyStoneInserted
} from '/server/imports/utils/stoneOperations';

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

  // 單機 MongoDB 無跨集合交易：先以單一原子 update 扣除石頭並寫入操作標記，再建立放置紀錄（固定 _id）。
  // 即使資料庫已提交但用戶端收到例外，也能以標記與紀錄是否存在判斷實際狀態，所有步驟皆可冪等重試。
  const companyStoneId = new Mongo.ObjectID();
  const opId = buildStoneOpId('place', companyStoneId);
  const stoneOp = { userId, opId, stoneType, delta: -1 };

  if (! applyStoneDelta(stoneOp)) {
    throw new Meteor.Error(403, `${stoneDisplayName(stoneType)}的數量不足，或找不到識別碼為 ${userId} 的使用者！`);
  }

  // 若無法確認紀錄是否已寫入，會拋出例外並保留操作標記（不退還），避免已提交的紀錄與退還石頭同時存在
  const inserted = ensureCompanyStoneInserted({ _id: companyStoneId, userId, companyId, stoneType, placedAt: new Date() });
  if (! inserted) {
    revertStoneDelta(stoneOp);
    throw new Meteor.Error(500, '放置石頭失敗，已退還石頭，請稍後再試！');
  }

  clearStoneOp(userId, opId);
}

limitMethod('placeStone');
