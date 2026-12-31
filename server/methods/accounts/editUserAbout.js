import { check, Match } from 'meteor/check';
import { Meteor } from 'meteor/meteor';
import { _ } from 'meteor/underscore';

import { dbLog } from '/db/dbLog';
import { dbUserArchive } from '/db/dbUserArchive';
import { validateAndNormalizeNicknameOrThrow } from '/common/imports/utils/nickname';
import { checkImageUrl } from '/server/imports/utils/checkImageUrl';
import { limitMethod } from '/server/imports/utils/rateLimit';
import { debug } from '/server/imports/utils/debug';
import { resourceManager } from '/server/imports/threading/resourceManager';
import { USER_ARCHIVE_LOCK_ID } from '/server/imports/threading/userArchiveLock';

const DEFAULT_NICKNAME_COOLDOWN_MS = 86400000;
const MAX_CAS_RETRIES = 10;

function formatRemainingCooldown(cooldownMs, elapsedMs) {
  const remainingMinutes = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 60000));

  return remainingMinutes >= 60
    ? `${Math.ceil(remainingMinutes / 60)} 小時`
    : `${remainingMinutes} 分鐘`;
}

export function buildSyncVersionCondition(prevSyncVersion) {
  if (prevSyncVersion === 0) {
    return {
      $or: [
        { 'profile.syncVersion': { $exists: false } },
        { 'profile.syncVersion': 0 }
      ]
    };
  }

  return { 'profile.syncVersion': prevSyncVersion };
}

export function buildNicknameCondition(expectedNickname) {
  if (expectedNickname === null) {
    return {
      $or: [
        { 'profile.nickname': { $exists: false } },
        { 'profile.nickname': null }
      ]
    };
  }

  return { 'profile.nickname': expectedNickname };
}

// 以 CAS 成功寫入主檔時取得的單調遞增 syncVersion 條件更新 dbUserArchive；
// 若另一較新請求已先將 dbUserArchive 更新至更高版本，舊版本的延遲寫入會被 MongoDB 原子略過。
export function writeUserArchiveSnapshot(userId, { syncVersion, about, nickname, lastNicknameChangedAt }) {
  const setFields = {
    syncVersion,
    about: about || { description: '' }
  };
  const unsetFields = {};

  if (nickname) {
    setFields.nickname = nickname;
  }
  else {
    unsetFields.nickname = '';
  }

  if (lastNicknameChangedAt) {
    setFields.lastNicknameChangedAt = lastNicknameChangedAt;
  }
  else {
    unsetFields.lastNicknameChangedAt = '';
  }

  const modifier = { $set: setFields };
  if (! _.isEmpty(unsetFields)) {
    modifier.$unset = unsetFields;
  }

  dbUserArchive.update({
    _id: userId,
    $or: [
      { syncVersion: { $exists: false } },
      { syncVersion: { $lt: syncVersion } }
    ]
  }, modifier);
}

Meteor.methods({
  editUserAbout(newUserAbout) {
    check(this.userId, String);
    check(newUserAbout, {
      description: String,
      picture: new Match.OneOf(String, null),
      nickname: Match.Optional(new Match.OneOf(String, null))
    });
    editUserAbout(this.userId, newUserAbout);

    return true;
  }
});
export function editUserAbout(userId, newUserAbout) {
  debug.log('editUserAbout', { userId, newUserAbout });

  resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID]);

  const userFields = {
    'profile.ban': 1,
    'profile.nickname': 1,
    'profile.lastNicknameChangedAt': 1,
    'profile.syncVersion': 1,
    'about.description': 1,
    'about.picture': 1
  };

  const initialUser = Meteor.users.findByIdOrThrow(userId, { fields: userFields });

  if (_.contains(initialUser.profile.ban, 'editUserAbout')) {
    throw new Meteor.Error(403, '您現在被金融管理會禁止了編輯個人資訊！');
  }

  const hasNicknameParam = newUserAbout.nickname !== undefined;
  const initialOldNickname = (initialUser.profile && initialUser.profile.nickname) || null;
  const normalizedNickname = hasNicknameParam
    ? validateAndNormalizeNicknameOrThrow(newUserAbout.nickname)
    : initialOldNickname;
  const cooldownMs = (Meteor.settings.public && Meteor.settings.public.minIntervalTimeBetweenNicknameChanges) || DEFAULT_NICKNAME_COOLDOWN_MS;

  if (hasNicknameParam && normalizedNickname !== null && normalizedNickname !== initialOldNickname) {
    const initialLastChangedAt = initialUser.profile && initialUser.profile.lastNicknameChangedAt;
    if (initialLastChangedAt) {
      const elapsedMs = Date.now() - initialLastChangedAt.getTime();
      if (elapsedMs < cooldownMs) {
        const remainingText = formatRemainingCooldown(cooldownMs, elapsedMs);
        throw new Meteor.Error(403, `距離上次修改暱稱尚未滿冷卻時間，請再等待約 ${remainingText}！`);
      }
    }
  }

  const currentPicture = initialUser.about ? initialUser.about.picture : undefined;
  const didYieldForImageCheck = Boolean(newUserAbout.picture && currentPicture !== newUserAbout.picture);
  if (didYieldForImageCheck) {
    checkImageUrl(newUserAbout.picture);
  }

  const aboutData = {
    description: newUserAbout.description
  };
  if (newUserAbout.picture) {
    aboutData.picture = newUserAbout.picture;
  }

  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID]);

    const currentUser = (attempt === 0 && ! didYieldForImageCheck)
      ? initialUser
      : Meteor.users.findByIdOrThrow(userId, { fields: userFields });

    if (_.contains(currentUser.profile.ban, 'editUserAbout')) {
      throw new Meteor.Error(403, '您現在被金融管理會禁止了編輯個人資訊！');
    }

    const prevSyncVersion = (currentUser.profile && typeof currentUser.profile.syncVersion === 'number')
      ? currentUser.profile.syncVersion
      : 0;
    const nextSyncVersion = prevSyncVersion + 1;
    const currentNickname = (currentUser.profile && currentUser.profile.nickname) || null;
    const currentLastChangedAt = (currentUser.profile && currentUser.profile.lastNicknameChangedAt) || null;
    const now = new Date();

    let effectiveAction = 'aboutOnly';
    if (hasNicknameParam) {
      if (normalizedNickname !== null) {
        if (normalizedNickname !== currentNickname) {
          if (currentLastChangedAt) {
            const elapsedMs = now.getTime() - currentLastChangedAt.getTime();
            if (elapsedMs < cooldownMs) {
              const remainingText = formatRemainingCooldown(cooldownMs, elapsedMs);
              throw new Meteor.Error(403, `距離上次修改暱稱尚未滿冷卻時間，請再等待約 ${remainingText}！`);
            }
          }
          effectiveAction = 'setNickname';
        }
      }
      else if (currentNickname !== null && currentNickname === initialOldNickname) {
        effectiveAction = 'clearNickname';
      }
    }

    const andConditions = [
      buildSyncVersionCondition(prevSyncVersion),
      buildNicknameCondition(currentNickname)
    ];

    let modifier;
    let nextNickname = currentNickname;
    let nextLastChangedAt = currentLastChangedAt;

    if (effectiveAction === 'setNickname') {
      const cooldownCutoff = new Date(now.getTime() - cooldownMs);
      andConditions.push({
        $or: [
          { 'profile.lastNicknameChangedAt': { $exists: false } },
          { 'profile.lastNicknameChangedAt': null },
          { 'profile.lastNicknameChangedAt': { $lte: cooldownCutoff } }
        ]
      });
      nextNickname = normalizedNickname;
      nextLastChangedAt = now;
      modifier = {
        $set: {
          about: aboutData,
          'profile.nickname': normalizedNickname,
          'profile.lastNicknameChangedAt': now,
          'profile.syncVersion': nextSyncVersion
        }
      };
    }
    else if (effectiveAction === 'clearNickname') {
      nextNickname = null;
      modifier = {
        $set: {
          about: aboutData,
          'profile.syncVersion': nextSyncVersion
        },
        $unset: {
          'profile.nickname': ''
        }
      };
    }
    else {
      modifier = {
        $set: {
          about: aboutData,
          'profile.syncVersion': nextSyncVersion
        }
      };
    }

    const updatedCount = Meteor.users.update({
      _id: userId,
      'profile.ban': { $ne: 'editUserAbout' },
      $and: andConditions
    }, modifier);

    if (updatedCount) {
      writeUserArchiveSnapshot(userId, {
        syncVersion: nextSyncVersion,
        about: aboutData,
        nickname: nextNickname,
        lastNicknameChangedAt: nextLastChangedAt
      });

      if (effectiveAction === 'setNickname' || effectiveAction === 'clearNickname') {
        dbLog.insert({
          logType: '修改暱稱',
          userId: [userId],
          data: {
            oldNickname: currentNickname,
            newNickname: nextNickname
          },
          createdAt: now
        });
      }

      return;
    }
  }

  throw new Meteor.Error(503, '個人資訊更新過於頻繁，請稍後再試！');
}
limitMethod('editUserAbout');
