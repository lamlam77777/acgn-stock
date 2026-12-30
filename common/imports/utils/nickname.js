import { Meteor } from 'meteor/meteor';

export const NICKNAME_MAX_LENGTH = 20;

export const RESERVED_NICKNAMES = [
  '無',
  '系統',
  '金管會',
  '!none',
  '!system',
  '!fsc',
  '!all'
];

const FORBIDDEN_BRACKET_REGEX = /[<>⟨⟩]/;

function hasControlInvisibleOrLoneSurrogateChar(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);

    // 檢查 UTF-16 代理對：放行合法成對的 Emoji / 擴展漢字，攔截孤立的高／低代理碼元
    if (code >= 0xD800 && code <= 0xDBFF) {
      const nextCode = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (nextCode >= 0xDC00 && nextCode <= 0xDFFF) {
        i += 1;
      }
      else {
        return true;
      }
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true;
    }
    else {
      const isControlChar = code <= 0x1F || (code >= 0x7F && code <= 0x9F);
      const isInvisibleOrBidiChar =
        code === 0x034F ||
        code === 0x061C ||
        (code >= 0x115F && code <= 0x1160) ||
        (code >= 0x17B4 && code <= 0x17B5) ||
        code === 0x180E ||
        (code >= 0x200B && code <= 0x200F) ||
        (code >= 0x2028 && code <= 0x202F) ||
        (code >= 0x2060 && code <= 0x206F) ||
        code === 0x2800 ||
        code === 0x3164 ||
        code === 0xFEFF ||
        code === 0xFFA0 ||
        (code >= 0xFFF0 && code <= 0xFFFF);

      if (isControlChar || isInvisibleOrBidiChar) {
        return true;
      }
    }
  }

  return false;
}

export function normalizeNickname(rawNickname) {
  if (rawNickname === null || rawNickname === undefined) {
    return null;
  }

  if (typeof rawNickname !== 'string') {
    return rawNickname;
  }

  const trimmed = rawNickname.trim();

  return trimmed.length > 0 ? trimmed : null;
}

export function validateNickname(rawNickname) {
  if (rawNickname !== null && rawNickname !== undefined && typeof rawNickname !== 'string') {
    return '暱稱格式錯誤！';
  }

  if (typeof rawNickname === 'string' && hasControlInvisibleOrLoneSurrogateChar(rawNickname)) {
    return '暱稱不可包含換行、控制字元或隱藏字元！';
  }

  const nickname = normalizeNickname(rawNickname);
  if (nickname === null) {
    return null;
  }

  if (nickname.length > NICKNAME_MAX_LENGTH) {
    return `暱稱不得超過 ${NICKNAME_MAX_LENGTH} 字！`;
  }

  if (FORBIDDEN_BRACKET_REGEX.test(nickname)) {
    return '暱稱不可包含「<」、「>」、「⟨」、「⟩」等特殊符號！';
  }

  const lowerNickname = nickname.toLowerCase();
  const isReserved = RESERVED_NICKNAMES.some((reserved) => {
    return reserved.toLowerCase() === lowerNickname;
  });

  if (isReserved) {
    return '此名稱為系統保留字，無法作為暱稱使用！';
  }

  return null;
}

export function validateAndNormalizeNicknameOrThrow(rawNickname) {
  const errorMessage = validateNickname(rawNickname);
  if (errorMessage) {
    throw new Meteor.Error(403, errorMessage);
  }

  return normalizeNickname(rawNickname);
}

export function getUserDisplayName(profile) {
  if (! profile) {
    return '';
  }

  return profile.nickname || profile.name || '';
}
