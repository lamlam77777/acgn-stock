import { Meteor } from 'meteor/meteor';
import { _ } from 'meteor/underscore';

import { dbResourceLock } from '/db/dbResourceLock';
import { resourceManager } from './resourceManager';
import { threadId } from './thread';

export const USER_ARCHIVE_LOCK_ID = 'userArchive';
export const ADMIN_GIFT_LOCK_ID = 'adminSendGift';

const LOCK_WAIT_INTERVAL_MS = 25;
const MAX_LOCK_WAIT_ATTEMPTS = 200;

function sleepForLockRetry(ms) {
  if (typeof Meteor._sleepForMs === 'function') {
    Meteor._sleepForMs(ms);
  }
}

function tryAcquireLockIds(task, lockIds) {
  const time = new Date();
  const acquiredIds = [];
  const release = () => {
    _.each(acquiredIds, (_id) => {
      dbResourceLock.remove({ _id, task, threadId, time });
    });
  };

  try {
    _.each(lockIds, (_id) => {
      dbResourceLock.insert({ _id, task, threadId, time });
      acquiredIds.push(_id);
    });
  }
  catch (err) {
    release();

    return null;
  }

  return release;
}

export function withUserArchiveOperationLock(task, lockIds, callback) {
  const uniqueLockIds = _.uniq(lockIds);

  resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID, ...uniqueLockIds]);

  const release = tryAcquireLockIds(task, uniqueLockIds);
  if (! release) {
    throw new Meteor.Error(503, '伺服器忙碌中...請稍候再試！');
  }

  try {
    // 雙重檢查：避免在檢查鎖與插入自身鎖之間，換季封存剛取得 season 或 userArchive 鎖
    resourceManager.throwErrorIsResourceIsLock(['season', USER_ARCHIVE_LOCK_ID]);

    return callback();
  }
  finally {
    release();
  }
}

export function acquireLockWithWait(task, lockId) {
  for (let attempt = 0; attempt < MAX_LOCK_WAIT_ATTEMPTS; attempt += 1) {
    const release = tryAcquireLockIds(task, [lockId]);
    if (release) {
      return release;
    }
    sleepForLockRetry(LOCK_WAIT_INTERVAL_MS);
  }

  throw new Meteor.Error(503, `等待資源鎖「${lockId}」釋放逾時！`);
}

export function waitForLockIdsToDrain(lockIds) {
  for (let attempt = 0; attempt < MAX_LOCK_WAIT_ATTEMPTS; attempt += 1) {
    if (! resourceManager.getResourceLock(lockIds)) {
      return;
    }
    sleepForLockRetry(LOCK_WAIT_INTERVAL_MS);
  }

  throw new Meteor.Error(503, '等待進行中的使用者管理操作完成逾時！');
}
