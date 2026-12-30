import { check, Match } from 'meteor/check';
import { Meteor } from 'meteor/meteor';
import { _ } from 'meteor/underscore';

import { dbLog } from '/db/dbLog';
import { dbUserArchive } from '/db/dbUserArchive';
import { validateAndNormalizeNicknameOrThrow } from '/common/imports/utils/nickname';
import { checkImageUrl } from '/server/imports/utils/checkImageUrl';
import { limitMethod } from '/server/imports/utils/rateLimit';
import { debug } from '/server/imports/utils/debug';

const DEFAULT_NICKNAME_COOLDOWN_MS = 86400000;

function formatRemainingCooldown(cooldownMs, elapsedMs) {
  const remainingMinutes = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 60000));

  return remainingMinutes >= 60
    ? `${Math.ceil(remainingMinutes / 60)} 小時`
    : `${remainingMinutes} 分鐘`;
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

  const user = Meteor.users.findByIdOrThrow(userId, {
    fields: {
      'profile.ban': 1,
      'profile.nickname': 1,
      'profile.lastNicknameChangedAt': 1,
      'about.description': 1,
      'about.picture': 1
    }
  });

  if (_.contains(user.profile.ban, 'editUserAbout')) {
    throw new Meteor.Error(403, '您現在被金融管理會禁止了編輯個人資訊！');
  }

  const hasNicknameParam = newUserAbout.nickname !== undefined;
  const oldNickname = (user.profile && user.profile.nickname) || null;
  const normalizedNickname = hasNicknameParam
    ? validateAndNormalizeNicknameOrThrow(newUserAbout.nickname)
    : oldNickname;
  const isNicknameChanged = hasNicknameParam && normalizedNickname !== oldNickname;
  const cooldownMs = (Meteor.settings.public && Meteor.settings.public.minIntervalTimeBetweenNicknameChanges) || DEFAULT_NICKNAME_COOLDOWN_MS;

  if (isNicknameChanged && normalizedNickname !== null) {
    const lastChangedAt = user.profile && user.profile.lastNicknameChangedAt;
    if (lastChangedAt) {
      const elapsedMs = Date.now() - lastChangedAt.getTime();
      if (elapsedMs < cooldownMs) {
        const remainingText = formatRemainingCooldown(cooldownMs, elapsedMs);
        throw new Meteor.Error(403, `距離上次修改暱稱尚未滿冷卻時間，請再等待約 ${remainingText}！`);
      }
    }
  }

  const currentPicture = user.about ? user.about.picture : undefined;
  if (newUserAbout.picture && currentPicture !== newUserAbout.picture) {
    checkImageUrl(newUserAbout.picture);
  }

  const aboutData = {
    description: newUserAbout.description
  };
  if (newUserAbout.picture) {
    aboutData.picture = newUserAbout.picture;
  }

  if (isNicknameChanged) {
    const now = new Date();
    let shouldInsertNicknameLog = true;

    if (normalizedNickname !== null) {
      const cooldownCutoff = new Date(now.getTime() - cooldownMs);
      const updatedCount = Meteor.users.update({
        _id: userId,
        'profile.ban': { $ne: 'editUserAbout' },
        $or: [
          { 'profile.lastNicknameChangedAt': { $exists: false } },
          { 'profile.lastNicknameChangedAt': null },
          { 'profile.lastNicknameChangedAt': { $lte: cooldownCutoff } }
        ]
      }, {
        $set: {
          about: aboutData,
          'profile.nickname': normalizedNickname,
          'profile.lastNicknameChangedAt': now
        }
      });

      if (! updatedCount) {
        throw new Meteor.Error(403, '距離上次修改暱稱尚未滿冷卻時間或目前已被禁止編輯個人資訊！');
      }

      dbUserArchive.update(userId, {
        $set: {
          about: aboutData,
          nickname: normalizedNickname,
          lastNicknameChangedAt: now
        }
      });
    }
    else {
      const updatedCount = Meteor.users.update({
        _id: userId,
        'profile.ban': { $ne: 'editUserAbout' },
        'profile.nickname': oldNickname
      }, {
        $set: {
          about: aboutData
        },
        $unset: {
          'profile.nickname': ''
        }
      });

      if (! updatedCount) {
        shouldInsertNicknameLog = false;
        const fallbackUpdatedCount = Meteor.users.update({
          _id: userId,
          'profile.ban': { $ne: 'editUserAbout' }
        }, {
          $set: {
            about: aboutData
          }
        });

        if (! fallbackUpdatedCount) {
          throw new Meteor.Error(403, '您現在被金融管理會禁止了編輯個人資訊！');
        }
      }

      dbUserArchive.update(userId, {
        $set: {
          about: aboutData
        },
        $unset: {
          nickname: ''
        }
      });
    }

    if (shouldInsertNicknameLog) {
      dbLog.insert({
        logType: '修改暱稱',
        userId: [userId],
        data: {
          oldNickname,
          newNickname: normalizedNickname
        },
        createdAt: now
      });
    }
  }
  else {
    const updatedCount = Meteor.users.update({
      _id: userId,
      'profile.ban': { $ne: 'editUserAbout' }
    }, {
      $set: { about: aboutData }
    });

    if (! updatedCount) {
      throw new Meteor.Error(403, '您現在被金融管理會禁止了編輯個人資訊！');
    }

    dbUserArchive.update(userId, {
      $set: { about: aboutData }
    });
  }
}
limitMethod('editUserAbout');
