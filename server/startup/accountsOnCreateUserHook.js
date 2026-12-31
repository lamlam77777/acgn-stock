import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';

import { dbLog } from '/db/dbLog';
import { dbUserArchive } from '/db/dbUserArchive';
import { validateNickname, normalizeNickname } from '/common/imports/utils/nickname';
import { debug } from '/server/imports/utils/debug';
import { resourceManager } from '/server/imports/threading/resourceManager';
import { USER_ARCHIVE_LOCK_ID } from '/server/imports/threading/userArchiveLock';

import '/common/accountsConfig';

Accounts.onCreateUser((options, user) => {
  debug.log('onCreateUser', options);

  // 換季或封存期間拒絕建立／恢復帳號（實際的互斥由 accountsInsertUserDocLock 以建帳鎖保證）
  resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID]);

  const { newUserInitialMoney, newUserBirthStones } = Meteor.settings.public;
  const rawProfile = (options && typeof options.profile === 'object' && options.profile) ? options.profile : {};

  // 嚴格由伺服器初始化所有權限、資產與狀態欄位，絕不信任 options.profile 傳入的 roles、ban、nickname、money 等欄位
  user.profile = {
    validateType: rawProfile.validateType,
    name: rawProfile.name,
    money: newUserInitialMoney,
    lastSeasonTotalWealth: 0,
    voteTickets: 0,
    vouchers: 0,
    stones: { birth: newUserBirthStones },
    ban: [],
    noLoginDayCount: 0,
    roles: []
  };
  user.about = { description: '' };

  if (user.services && user.services.google) {
    const email = user.services.google.email;
    user.profile.validateType = 'Google';
    user.profile.name = email;
  }

  const existingArchiveUser = dbUserArchive.findOne({
    name: user.profile.name,
    validateType: user.profile.validateType
  });

  if (existingArchiveUser) {
    user._id = existingArchiveUser._id;
    user.profile.name = existingArchiveUser.name;

    const archiveUpdateModifier = {
      $set: { status: 'registered' }
    };
    const archivedNickname = normalizeNickname(existingArchiveUser.nickname);
    if (archivedNickname && validateNickname(archivedNickname) === null) {
      user.profile.nickname = archivedNickname;
      if (archivedNickname !== existingArchiveUser.nickname) {
        archiveUpdateModifier.$set.nickname = archivedNickname;
      }
    }
    else if (existingArchiveUser.nickname !== undefined) {
      archiveUpdateModifier.$unset = { nickname: '' };
    }

    if (existingArchiveUser.lastNicknameChangedAt instanceof Date) {
      user.profile.lastNicknameChangedAt = existingArchiveUser.lastNicknameChangedAt;
    }

    if (typeof existingArchiveUser.syncVersion === 'number') {
      user.profile.syncVersion = existingArchiveUser.syncVersion;
    }

    user.profile.roles = Array.isArray(existingArchiveUser.roles) ? existingArchiveUser.roles : [];
    user.profile.stones.saint = existingArchiveUser.saintStones || 0;
    user.profile.ban = Array.isArray(existingArchiveUser.ban) ? existingArchiveUser.ban : [];
    user.about = existingArchiveUser.about || { description: '' };
    dbUserArchive.update(existingArchiveUser._id, archiveUpdateModifier);
  }
  else {
    if (user.profile.validateType === 'Google') {
      throw new Meteor.Error(403, '暫時停止以Google帳號進行註冊！');
    }

    dbUserArchive.insert({
      _id: user._id,
      status: 'registered',
      name: user.profile.name,
      validateType: user.profile.validateType,
      roles: [],
      saintStones: 0,
      ban: [],
      about: user.about
    });
  }

  dbLog.insert({
    logType: '驗證通過',
    userId: [user._id],
    data: {
      money: newUserInitialMoney
    },
    createdAt: new Date()
  });

  return user;
});
