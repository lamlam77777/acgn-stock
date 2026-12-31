import { Meteor } from 'meteor/meteor';
import { _ } from 'meteor/underscore';

import { dbUserArchive } from '/db/dbUserArchive';
import {
  USER_ARCHIVE_LOCK_ID,
  ADMIN_GIFT_LOCK_ID,
  ACCOUNT_CREATION_LOCK_ID,
  acquireLockWithWait,
  waitForLockIdsToDrain
} from '/server/imports/threading/userArchiveLock';
import {
  buildSyncVersionCondition,
  buildNicknameCondition
} from '/server/methods/accounts/editUserAbout';

const MAX_PER_USER_ARCHIVE_RETRIES = 20;
const MAX_SWEEP_PASSES = 10;

function isSameOptionalDate(dateA, dateB) {
  const timeA = dateA instanceof Date ? dateA.getTime() : null;
  const timeB = dateB instanceof Date ? dateB.getTime() : null;

  return timeA === timeB;
}

function buildLastNicknameChangedAtCondition(expectedDate) {
  if (! expectedDate) {
    return {
      $or: [
        { 'profile.lastNicknameChangedAt': { $exists: false } },
        { 'profile.lastNicknameChangedAt': null }
      ]
    };
  }

  return { 'profile.lastNicknameChangedAt': expectedDate };
}

function normalizeAboutSnapshot(about) {
  const result = {
    description: (about && typeof about.description === 'string') ? about.description : ''
  };
  if (about && typeof about.picture === 'string' && about.picture) {
    result.picture = about.picture;
  }

  return result;
}

function buildArraySnapshotCondition(fieldPath, normalizedArray) {
  if (normalizedArray.length === 0) {
    return {
      $or: [
        { [fieldPath]: { $exists: false } },
        { [fieldPath]: [] }
      ]
    };
  }

  return { [fieldPath]: normalizedArray };
}

function buildSaintStonesSnapshotCondition(rawSaintStones) {
  if (rawSaintStones === 0) {
    return {
      $or: [
        { 'profile.stones.saint': { $exists: false } },
        { 'profile.stones.saint': 0 }
      ]
    };
  }

  return { 'profile.stones.saint': rawSaintStones };
}

function isArchiveAlignedWithSnapshot(verifiedArchive, expectedArchive) {
  if (! verifiedArchive || verifiedArchive.status !== 'archived') {
    return false;
  }

  const archiveSyncVersion = typeof verifiedArchive.syncVersion === 'number' ? verifiedArchive.syncVersion : 0;
  const archiveRoles = Array.isArray(verifiedArchive.roles) ? verifiedArchive.roles : [];
  const archiveBan = Array.isArray(verifiedArchive.ban) ? verifiedArchive.ban : [];
  const archiveSaintStones = typeof verifiedArchive.saintStones === 'number' ? verifiedArchive.saintStones : 0;
  const archiveNickname = verifiedArchive.nickname || null;

  return (
    archiveSyncVersion === expectedArchive.syncVersion &&
    verifiedArchive.name === expectedArchive.name &&
    verifiedArchive.validateType === expectedArchive.validateType &&
    _.isEqual(archiveRoles, expectedArchive.roles) &&
    _.isEqual(archiveBan, expectedArchive.ban) &&
    archiveSaintStones === expectedArchive.saintStones &&
    archiveNickname === expectedArchive.nickname &&
    isSameOptionalDate(verifiedArchive.lastNicknameChangedAt, expectedArchive.lastNicknameChangedAt) &&
    _.isEqual(normalizeAboutSnapshot(verifiedArchive.about), expectedArchive.about)
  );
}

export function archiveAndRemoveSingleUser(userId) {
  for (let attempt = 0; attempt < MAX_PER_USER_ARCHIVE_RETRIES; attempt += 1) {
    const userData = Meteor.users.findOne(userId);
    if (! userData) {
      return;
    }

    const profile = userData.profile || {};
    const stones = profile.stones || {};
    const userSyncVersion = typeof profile.syncVersion === 'number' ? profile.syncVersion : 0;
    const normalizedRoles = Array.isArray(profile.roles) ? profile.roles : [];
    const normalizedBan = Array.isArray(profile.ban) ? profile.ban : [];
    const rawSaintStones = typeof stones.saint === 'number' ? stones.saint : 0;
    const normalizedSaintStones = Math.max(0, rawSaintStones);
    const normalizedAbout = normalizeAboutSnapshot(userData.about);
    const currentNickname = profile.nickname || null;
    const currentLastNicknameChangedAt = profile.lastNicknameChangedAt instanceof Date ? profile.lastNicknameChangedAt : null;

    const archiveSet = {
      status: 'archived',
      name: profile.name,
      validateType: profile.validateType,
      roles: normalizedRoles,
      saintStones: normalizedSaintStones,
      ban: normalizedBan,
      about: normalizedAbout,
      syncVersion: userSyncVersion
    };
    const archiveUnset = {};

    if (currentNickname) {
      archiveSet.nickname = currentNickname;
    }
    else {
      archiveUnset.nickname = '';
    }

    if (currentLastNicknameChangedAt) {
      archiveSet.lastNicknameChangedAt = currentLastNicknameChangedAt;
    }
    else {
      archiveUnset.lastNicknameChangedAt = '';
    }

    const existingArchive = dbUserArchive.findOne(userId, { fields: { _id: 1 } });
    if (! existingArchive) {
      const insertDoc = Object.assign({ _id: userId }, archiveSet);
      try {
        dbUserArchive.insert(insertDoc);
      }
      catch (err) {
        // 若剛好與建帳併發寫入同一 _id，交由下方條件更新收斂
      }
    }

    // 單一原子條件更新：僅在封存庫之 syncVersion 未超前本次讀取的主檔快照時，才寫入全部封存欄位
    // （status、name、validateType、roles、ban、saintStones、about、nickname、lastNicknameChangedAt、syncVersion）
    const archiveModifier = { $set: archiveSet };
    if (! _.isEmpty(archiveUnset)) {
      archiveModifier.$unset = archiveUnset;
    }
    dbUserArchive.update({
      _id: userId,
      $or: [
        { syncVersion: { $exists: false } },
        { syncVersion: { $lte: userSyncVersion } }
      ]
    }, archiveModifier);

    // 刪除主檔前確認封存庫已存在、狀態為 archived 且所有受保護欄位皆與本次主檔快照完全一致，
    // 並於 remove selector 同時比對 syncVersion 與各快照欄位；若期間有任何更新則不會命中刪除並自動重試。
    const verifiedArchive = dbUserArchive.findOne(userId, {
      fields: {
        status: 1,
        syncVersion: 1,
        name: 1,
        validateType: 1,
        roles: 1,
        ban: 1,
        saintStones: 1,
        nickname: 1,
        lastNicknameChangedAt: 1,
        about: 1
      }
    });

    const expectedArchive = {
      syncVersion: userSyncVersion,
      name: profile.name,
      validateType: profile.validateType,
      roles: normalizedRoles,
      ban: normalizedBan,
      saintStones: normalizedSaintStones,
      nickname: currentNickname,
      lastNicknameChangedAt: currentLastNicknameChangedAt,
      about: normalizedAbout
    };

    if (isArchiveAlignedWithSnapshot(verifiedArchive, expectedArchive)) {
      Meteor.users.remove({
        _id: userId,
        'profile.name': profile.name,
        'profile.validateType': profile.validateType,
        $and: [
          buildSyncVersionCondition(userSyncVersion),
          buildNicknameCondition(currentNickname),
          buildLastNicknameChangedAtCondition(currentLastNicknameChangedAt),
          buildArraySnapshotCondition('profile.roles', normalizedRoles),
          buildArraySnapshotCondition('profile.ban', normalizedBan),
          buildSaintStonesSnapshotCondition(rawSaintStones)
        ]
      });

      if (! Meteor.users.findOne(userId, { fields: { _id: 1 } })) {
        return;
      }
    }
  }

  throw new Meteor.Error(503, `封存使用者「${userId}」時發生持續性併發衝突！`);
}

function sweepAndArchiveUsers(useResourceLock) {
  for (let pass = 0; pass < MAX_SWEEP_PASSES; pass += 1) {
    const remainingUsers = Meteor.users.find({}, { fields: { _id: 1 } }).fetch();
    if (remainingUsers.length === 0) {
      return;
    }

    remainingUsers.forEach(({ _id }) => {
      if (! useResourceLock) {
        archiveAndRemoveSingleUser(_id);

        return;
      }

      const releaseUserLock = acquireLockWithWait('archiveAndRemoveSingleUser', `user${_id}`);
      try {
        archiveAndRemoveSingleUser(_id);
      }
      finally {
        releaseUserLock();
      }
    });
  }

  if (Meteor.users.find({}, { fields: { _id: 1 } }).count() > 0) {
    throw new Meteor.Error(503, '換季封存使用者資料未能於重試上限內收斂完成！');
  }
}

export function archiveAndRemoveUsersForNewRound(options = {}) {
  const useResourceLock = options.useResourceLock !== false;
  if (! useResourceLock) {
    sweepAndArchiveUsers(false);

    return;
  }

  const releaseArchiveLock = acquireLockWithWait('archiveAndRemoveUsersForNewRound', USER_ARCHIVE_LOCK_ID);
  try {
    // 取得封存鎖後，新的建帳／恢復帳號已被拒絕；等待已開始的送禮與建帳流程完成後，再掃描所有使用者
    waitForLockIdsToDrain([ADMIN_GIFT_LOCK_ID, ACCOUNT_CREATION_LOCK_ID]);
    sweepAndArchiveUsers(true);
  }
  finally {
    releaseArchiveLock();
  }
}
