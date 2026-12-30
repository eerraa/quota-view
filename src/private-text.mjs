// 사람이 적은 표시용 문구에 들어가면 안 되는 값: 제어 문자, 키, 토큰, 계정 ID.
// 이메일은 막지 않는다. 자동으로 가져온 값이 아니라 사용자가 계정을 구분하려고 직접 적은 것이고, 권한을 켠 기기에만 나간다.
const PRIVATE_TEXT = /[\x00-\x1f\x7f]|(?<![a-z0-9])(?:sk-[\w-]{8,}|qv_[\w-]{12,}|(?:org|proj|user)[-_][a-z0-9_-]{8,}(?![\w.+-]*@))/i;
export const LABEL_MAX = 40;
/** 다른 기기에 보여도 되는 짧은 문구면 앞뒤 공백을 뺀 값, 아니면 null. */
export function publicText(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length <= LABEL_MAX && !PRIVATE_TEXT.test(text) ? text : null;
}
