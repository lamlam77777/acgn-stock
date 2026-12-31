import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';

import { dbLog } from '/db/dbLog';
import { userRoleMap, roleDisplayName, isRoleManageable } from '/db/users';
import { withUserArchiveOperationLock } from '/server/imports/threading/userArchiveLock';
import { debug } from '/server/imports/utils/debug';
import { limitMethod } from '/server/imports/utils/rateLimit';

Meteor.methods({
  assignUserRole({ userId, role, reason }) {
    check(this.userId, String);
    check(role, new Match.OneOf(...Object.keys(userRoleMap)));
    check(reason, String);
    assignUserRole(Meteor.user(), { userId, role, reason });

    return true;
  }
});

export function assignUserRole(currentUser, { userId, role, reason }) {
  debug.log('assignUserRole', { currentUser, userId, role, reason });

  if (! isRoleManageable(currentUser, role)) {
    throw new Meteor.Error(403, '權限不足，無法進行此操作！');
  }

  const { _id: currentUserId } = currentUser;

  withUserArchiveOperationLock('assignUserRole', [`user${userId}`], () => {
    const user = Meteor.users.findByIdOrThrow(userId, { fields: { 'profile.roles': 1 } });

    if (user.profile.roles.includes(role)) {
      throw new Meteor.Error(404, `使用者 ${userId} 已經具有 ${roleDisplayName(role)} 的身份！`);
    }

    const updatedCount = Meteor.users.update({
      _id: userId,
      'profile.roles': { $ne: role }
    }, {
      $addToSet: { 'profile.roles': role },
      $inc: { 'profile.syncVersion': 1 }
    });
    if (! updatedCount) {
      if (! Meteor.users.findOne(userId, { fields: { _id: 1 } })) {
        throw new Meteor.Error(404, `找不到識別碼為「${userId}」的使用者！`);
      }
      throw new Meteor.Error(404, `使用者 ${userId} 已經具有 ${roleDisplayName(role)} 的身份！`);
    }

    dbLog.insert({
      logType: '身份指派',
      userId: [currentUserId, userId],
      data: { role, reason },
      createdAt: new Date()
    });
  });
}

limitMethod('assignUserRole');
