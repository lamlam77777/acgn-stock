import { Meteor } from 'meteor/meteor';

import { dbCompanyStones } from '/db/dbCompanyStones';

const MAX_ATTEMPTS = 3;

// 石頭放置／領回需同時寫入 Meteor.users 與 dbCompanyStones，單機 MongoDB 沒有跨集合交易。
// 作法：使用者石頭數量的異動與「操作 ID」標記在同一個原子 update 中完成（標記存於 profile.stoneOps），
// 因此即使資料庫已提交但用戶端收到網路例外，也能以標記是否存在得知該次異動是否已生效，
// 所有步驟（異動、補償、收尾）皆具冪等性，可安全重試。

export function buildStoneOpId(type, companyStoneId) {
  return `${type}:${companyStoneId._str || String(companyStoneId)}`;
}

export function hasStoneOp(userId, opId) {
  return !! Meteor.users.findOne({ _id: userId, 'profile.stoneOps': opId }, { fields: { _id: 1 } });
}

function buildIncFields(stoneType, delta) {
  const incFields = { [`profile.stones.${stoneType}`]: delta };
  if (stoneType === 'saint') {
    incFields['profile.syncVersion'] = 1;
  }

  return incFields;
}

// 以單一原子 update 套用石頭異動並寫入操作標記；回傳 true 代表此操作已生效（含「先前結果不確定但實際已提交」）
export function applyStoneDelta({ userId, opId, stoneType, delta }) {
  const selector = { _id: userId, 'profile.stoneOps': { $ne: opId } };
  if (delta < 0) {
    selector[`profile.stones.${stoneType}`] = { $gte: -delta };
  }
  const modifier = { $inc: buildIncFields(stoneType, delta), $addToSet: { 'profile.stoneOps': opId } };

  let lastError = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      if (Meteor.users.update(selector, modifier)) {
        return true;
      }

      // 更新筆數為零：可能是條件不符，或先前（結果不確定的）嘗試已提交
      return hasStoneOp(userId, opId);
    }
    catch (err) {
      lastError = err;
      try {
        if (hasStoneOp(userId, opId)) {
          return true;
        }
      }
      catch (checkError) {
        // 無法確認，進入下一次重試（update 帶有標記條件，重複執行不會重複異動）
      }
    }
  }

  throw lastError;
}

// 僅在操作標記仍存在時，反向還原石頭異動並移除標記（冪等）；回傳 true 代表已還原或本來就未生效
export function revertStoneDelta({ userId, opId, stoneType, delta }) {
  const modifier = { $inc: buildIncFields(stoneType, -delta), $pull: { 'profile.stoneOps': opId } };

  let lastError = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      Meteor.users.update({ _id: userId, 'profile.stoneOps': opId }, modifier);

      return ! hasStoneOp(userId, opId);
    }
    catch (err) {
      lastError = err;
    }
  }

  throw lastError;
}

// 兩個集合皆已確認完成後，移除操作標記；失敗僅殘留無害的標記，不影響結果
export function clearStoneOp(userId, opId) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      Meteor.users.update(userId, { $pull: { 'profile.stoneOps': opId } });

      return;
    }
    catch (err) {
      // 重試
    }
  }
}

// 確保放置紀錄存在（固定 _id，重試安全）；回傳 true 確認存在，false 確認不存在，無法確認時拋出例外
export function ensureCompanyStoneInserted(doc) {
  let lastError = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      if (dbCompanyStones.findOne(doc._id, { fields: { _id: 1 } })) {
        return true;
      }
      dbCompanyStones.insert(doc);

      return true;
    }
    catch (err) {
      lastError = err;
    }
  }

  try {
    return !! dbCompanyStones.findOne(doc._id, { fields: { _id: 1 } });
  }
  catch (err) {
    throw lastError;
  }
}

// 確保放置紀錄已移除（重試安全）；回傳 true 確認已不存在，false 確認仍存在，無法確認時拋出例外
export function ensureCompanyStoneRemoved(companyStoneId) {
  let lastError = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      dbCompanyStones.remove(companyStoneId);
      if (! dbCompanyStones.findOne(companyStoneId, { fields: { _id: 1 } })) {
        return true;
      }
    }
    catch (err) {
      lastError = err;
    }
  }

  try {
    return ! dbCompanyStones.findOne(companyStoneId, { fields: { _id: 1 } });
  }
  catch (err) {
    throw lastError || err;
  }
}
