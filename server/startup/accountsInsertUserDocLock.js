import { Accounts } from 'meteor/accounts-base';

import { withAccountCreationLock } from '/server/imports/threading/userArchiveLock';

// 所有建帳路徑（Accounts.createUser、OAuth 登入）最後都會經過 Accounts.insertUserDoc，
// 其內部包含 onCreateUser hook（可能從 dbUserArchive 恢復資料）與 Meteor.users 寫入；
// 將整段流程包在建帳鎖中，讓換季封存可以等待進行中的建帳完成，並在封存期間拒絕新的建帳。
export function installAccountCreationLock(accounts) {
  if (accounts.insertUserDoc.isAccountCreationLocked) {
    return;
  }

  const originalInsertUserDoc = accounts.insertUserDoc;
  const lockedInsertUserDoc = function(...args) {
    return withAccountCreationLock('insertUserDoc', () => {
      return originalInsertUserDoc.apply(accounts, args);
    });
  };
  lockedInsertUserDoc.isAccountCreationLocked = true;
  accounts.insertUserDoc = lockedInsertUserDoc;
}

installAccountCreationLock(Accounts);
