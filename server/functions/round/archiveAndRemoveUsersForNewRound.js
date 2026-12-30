import { Meteor } from 'meteor/meteor';
import { _ } from 'meteor/underscore';

import { dbUserArchive } from '/db/dbUserArchive';
import { buildSyncVersionCondition } from '/server/methods/accounts/editUserAbout';

const MAX_PER_USER_ARCHIVE_RETRIES = 20;
const MAX_SWEEP_PASSES = 10;

export function archiveAndRemoveSingleUser(userId) {
  for (let attempt = 0; attempt < MAX_PER_USER_ARCHIVE_RETRIES; attempt += 1) {
    const userData = Meteor.users.findOne(userId);
    if (! userData) {
      return;
    }

    const profile = userData.profile || {};
    const stones = profile.stones || {};
    const userSyncVersion = typeof profile.syncVersion === 'number' ? profile.syncVersion : 0;

    const baseArchiveSet = {
      status: 'archived',
      name: profile.name,
      validateType: profile.validateType,
      roles: Array.isArray(profile.roles) ? profile.roles : [],
      saintStones: stones.saint || 0,
      ban: Array.isArray(profile.ban) ? profile.ban : []
    };

    const snapshotSet = {
      about: userData.about || { description: '' }
    };
    const snapshotUnset = {};

    if (profile.nickname) {
      snapshotSet.nickname = profile.nickname;
    }
    else {
      snapshotUnset.nickname = '';
    }

    if (profile.lastNicknameChangedAt) {
      snapshotSet.lastNicknameChangedAt = profile.lastNicknameChangedAt;
    }
    else {
      snapshotUnset.lastNicknameChangedAt = '';
    }

    if (typeof profile.syncVersion === 'number') {
      snapshotSet.syncVersion = profile.syncVersion;
    }
    else {
      snapshotUnset.syncVersion = '';
    }

    const existingArchive = dbUserArchive.findOne(userId, { fields: { _id: 1 } });
    if (! existingArchive) {
      const insertDoc = Object.assign({ _id: userId }, baseArchiveSet, snapshotSet);
      try {
        dbUserArchive.insert(insertDoc);
      }
      catch (err) {
        // 若剛好與建帳併發寫入同一 _id，交由下方條件更新收斂
      }
    }

    // 1. 將封存狀態設為 archived，並同步賽季結束時主檔的權限、禁令與聖晶石數量
    dbUserArchive.update({ _id: userId }, { $set: baseArchiveSet });

    // 2. 僅在封存庫之 syncVersion 未超前本次讀取的主檔快照時，才同步簡介、暱稱與冷卻時間，防止舊快照覆寫同時完成的較新暱稱
    const snapshotModifier = { $set: snapshotSet };
    if (! _.isEmpty(snapshotUnset)) {
      snapshotModifier.$unset = snapshotUnset;
    }
    dbUserArchive.update({
      _id: userId,
      $or: [
        { syncVersion: { $exists: false } },
        { syncVersion: { $lte: userSyncVersion } }
      ]
    }, snapshotModifier);

    // 3. 刪除主檔前確認封存庫已存在、狀態為 archived 且版本不落後於主檔快照，並以相同 syncVersion 條件移除主檔；
    // 若期間使用者又完成了一次修改使主檔 syncVersion 遞增，條件刪除不會命中，將自動重試同步最新快照後再移除。
    const verifiedArchive = dbUserArchive.findOne(userId, {
      fields: {
        status: 1,
        syncVersion: 1
      }
    });
    const archiveSyncVersion = (verifiedArchive && typeof verifiedArchive.syncVersion === 'number')
      ? verifiedArchive.syncVersion
      : 0;

    if (verifiedArchive && verifiedArchive.status === 'archived' && archiveSyncVersion >= userSyncVersion) {
      Meteor.users.remove({
        _id: userId,
        $and: [
          buildSyncVersionCondition(userSyncVersion)
        ]
      });

      if (! Meteor.users.findOne(userId, { fields: { _id: 1 } })) {
        return;
      }
    }
  }

  throw new Meteor.Error(503, `封存使用者「${userId}」時發生持續性併發衝突！`);
}

export function archiveAndRemoveUsersForNewRound() {
  for (let pass = 0; pass < MAX_SWEEP_PASSES; pass += 1) {
    const remainingUsers = Meteor.users.find({}, { fields: { _id: 1 } }).fetch();
    if (remainingUsers.length === 0) {
      return;
    }

    remainingUsers.forEach(({ _id }) => {
      archiveAndRemoveSingleUser(_id);
    });
  }

  if (Meteor.users.find({}, { fields: { _id: 1 } }).count() > 0) {
    throw new Meteor.Error(503, '換季封存使用者資料未能於重試上限內收斂完成！');
  }
}
