import { Meteor } from 'meteor/meteor';
import { check, Match } from 'meteor/check';
import { _ } from 'meteor/underscore';

import { computeActiveUserIds } from '/server/imports/utils/computeActiveUserIds';
import { ADMIN_GIFT_LOCK_ID, withUserArchiveOperationLock } from '/server/imports/threading/userArchiveLock';
import { dbLog } from '/db/dbLog';
import { debug } from '/server/imports/utils/debug';
import { guardUser } from '/common/imports/guards';

// TODO 將 client 端的定義一同合併
const userTypeDisplayNameMap = {
  all: '全體玩家',
  active: '活躍玩家',
  recentlyLoggedIn: '近日內有登入的玩家',
  specified: '指定玩家'
};

// TODO 將 client 端的定義一同合併
const giftTypeDisplayNameMap = {
  saintStone: '聖晶石',
  rainbowStone: '彩虹石',
  rainbowStoneFragment: '彩紅石碎片',
  questStone: '任務石',
  money: '金錢',
  voucher: '消費券',
  voteTicket: '推薦票'
};

Meteor.methods({
  adminSendGift({ userType, giftType, amount, reason, days, users }) {
    check(this.userId, String);
    check(userType, Match.OneOf(...Object.keys(userTypeDisplayNameMap)));
    check(giftType, Match.OneOf(...Object.keys(giftTypeDisplayNameMap)));
    check(amount, Match.Integer);
    check(reason, String);

    if (userType === 'specified') {
      check(users, [String]);
    }

    if (userType === 'recentlyLoggedIn') {
      check(days, Match.Integer);
    }

    adminSendGift(Meteor.user(), { userType, giftType, amount, reason, days, users });

    return true;
  }
});
export function adminSendGift(currentUser, { userType, giftType, amount, reason, days, users }) {
  debug.log('adminSendGift', { currentUser, userType, giftType, amount, reason, days, users });

  guardUser(currentUser).checkHasAnyRoles('superAdmin', 'planner');

  if (amount < -10000) {
    throw new Meteor.Error(403, '數量需至少為 1，但允許負數，負數情況請謹慎使用！');
  }

  if (reason.length < 1) {
    throw new Meteor.Error(403, '送禮原因必須大於 1 字！');
  }

  if (reason.length > 200) {
    throw new Meteor.Error(403, '送禮原因必須在 200 字以內！');
  }

  if (userType === 'specified' && users.length < 1) {
    throw new Meteor.Error(403, `玩家列表至少需有一人！`);
  }

  if (userType === 'recentlyLoggedIn' && days < 1) {
    throw new Meteor.Error(403, `天數至少為一天！`);
  }

  const userModifier = {};

  switch (giftType) {
    case 'saintStone':
      userModifier.$inc = {
        'profile.stones.saint': amount,
        'profile.syncVersion': 1
      };
      break;
    case 'rainbowStone':
      userModifier.$inc = { 'profile.stones.rainbow': amount };
      break;
    case 'rainbowStoneFragment':
      userModifier.$inc = { 'profile.stones.rainbowFragment': amount };
      break;
    case 'questStone':
      userModifier.$inc = { 'profile.stones.quest': amount };
      break;
    case 'money':
      userModifier.$inc = { 'profile.money': amount };
      break;
    case 'voucher':
      userModifier.$inc = { 'profile.vouchers': amount };
      break;
    case 'voteTicket':
      userModifier.$inc = { 'profile.voteTickets': amount };
      break;
    default:
      throw new Meteor.Error(403, '不合法的禮物類型！');
  }

  withUserArchiveOperationLock('adminSendGift', [ADMIN_GIFT_LOCK_ID], () => {
    const userFilter = {};
    let uniqueTargetUsers = null;

    switch (userType) {
      case 'all':
        // no-op
        break;
      case 'active':
        userFilter._id = { $in: computeActiveUserIds() };
        break;
      case 'recentlyLoggedIn':
        userFilter['status.lastLogin.date'] = { $gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) };
        break;
      case 'specified':
        uniqueTargetUsers = _.uniq(users);
        if (Meteor.users.find({ _id: { $in: uniqueTargetUsers } }, { fields: { _id: 1 } }).count() !== uniqueTargetUsers.length) {
          throw new Meteor.Error(404, '找不到指定的目標玩家！');
        }
        userFilter._id = { $in: uniqueTargetUsers };
        break;
      default:
        throw new Meteor.Error(403, '不合法的玩家類型！');
    }

    const updatedCount = Meteor.users.update(userFilter, userModifier, { multi: true });
    if (! updatedCount) {
      throw new Meteor.Error(404, '沒有任何符合條件的目標玩家可供發送禮物！');
    }
    if (userType === 'specified' && updatedCount !== uniqueTargetUsers.length) {
      throw new Meteor.Error(409, '部分指定玩家資料於送禮期間發生變動，請重新確認後再試！');
    }

    const logUserIds = [currentUser._id];

    if (userType === 'specified') {
      logUserIds.push(...uniqueTargetUsers);
    }
    else {
      logUserIds.push('!all');
    }

    const logData = { userType, giftType, amount, reason };

    if (userType === 'recentlyLoggedIn') {
      logData.days = days;
    }

    dbLog.insert({
      logType: '營運送禮',
      userId: logUserIds,
      data: logData,
      createdAt: new Date()
    });
  });
}
