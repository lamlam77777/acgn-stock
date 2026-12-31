import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';

import { dbViolationCases } from '/db/dbViolationCases';
import { dbLog } from '/db/dbLog';
import {
  buildSyncVersionCondition,
  writeUserArchiveSnapshot
} from '/server/methods/accounts/editUserAbout';
import { debug } from '/server/imports/utils/debug';
import { limitMethod } from '/server/imports/utils/rateLimit';
import { resourceManager } from '/server/imports/threading/resourceManager';
import { USER_ARCHIVE_LOCK_ID } from '/server/imports/threading/userArchiveLock';
import { guardUser } from '/common/imports/guards';
import { notifyUsersForFscLog } from './helpers';

const MAX_CAS_RETRIES = 10;

Meteor.methods({
  clearUserAbout({ userId, reason, violationCaseId }) {
    check(this.userId, String);
    check(userId, String);
    check(reason, String);
    check(violationCaseId, Match.Optional(String));

    clearUserAbout(Meteor.user(), { userId, reason, violationCaseId });

    return true;
  }
});
export function clearUserAbout(currentUser, { userId, reason, violationCaseId }) {
  debug.log('clearUserAbout', { user: currentUser, userId, reason, violationCaseId });

  guardUser(currentUser).checkHasRole('fscMember');
  resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID]);

  if (violationCaseId) {
    dbViolationCases.findByIdOrThrow(violationCaseId, { fields: { _id: 1 } });
  }

  const clearedAbout = { description: '' };
  let synced = false;

  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    const targetUser = Meteor.users.findByIdOrThrow(userId, {
      fields: {
        'profile.lastNicknameChangedAt': 1,
        'profile.syncVersion': 1
      }
    });

    const prevSyncVersion = (targetUser.profile && typeof targetUser.profile.syncVersion === 'number')
      ? targetUser.profile.syncVersion
      : 0;
    const nextSyncVersion = prevSyncVersion + 1;
    const currentLastChangedAt = (targetUser.profile && targetUser.profile.lastNicknameChangedAt) || null;

    const updatedCount = Meteor.users.update({
      _id: userId,
      $and: [
        buildSyncVersionCondition(prevSyncVersion)
      ]
    }, {
      $set: {
        about: clearedAbout,
        'profile.syncVersion': nextSyncVersion
      },
      $unset: {
        'profile.nickname': ''
      }
    });

    if (updatedCount) {
      writeUserArchiveSnapshot(userId, {
        syncVersion: nextSyncVersion,
        about: clearedAbout,
        nickname: null,
        lastNicknameChangedAt: currentLastChangedAt
      });
      synced = true;
      break;
    }
  }

  if (! synced) {
    throw new Meteor.Error(503, '個人資訊更新過於頻繁，請稍後再試！');
  }

  dbLog.insert({
    logType: '清除簡介',
    userId: [currentUser._id, userId],
    data: { reason, violationCaseId },
    createdAt: new Date()
  });
  notifyUsersForFscLog(userId);
}

limitMethod('clearUserAbout');
