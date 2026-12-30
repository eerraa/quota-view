// 이 표의 순서가 관리 화면, CLI 도움말과 목록의 순서다.
// 잔여량, 요금제, 비활성 구독은 조회 화면의 기본 내용이라 권한으로 나누지 않는다.
// levels가 있으면 그중 하나를 고르고, 없으면 켜고 끈다. 첫 단계가 꺼짐이다.
export const PERMISSIONS = [
  { field:'activity', option:'activity', id:'activity', label:'사용 현황', initial:'own', levels:[
    { value:'off', label:'표시 안 함' },
    { value:'own', label:'내 요청만', shown:'내 사용 현황', hint:'이 토큰과 이름이 같은 API 키로 보낸 요청' },
    { value:'all', label:'모든 요청', shown:'모든 사용 현황', hint:'모든 기기를 합친 것. 다른 사람이 언제 일하는지도 드러납니다' },
  ] },
  { field:'showNotes', option:'notes', id:'show-notes', label:'계정 메모', hint:'메모에 적은 이메일도 그대로 보입니다' },
  { field:'showApi', option:'api', id:'api', label:'API 비용', hint:'조직 전체의 잔액도 함께 보입니다' },
];

export const isPermission = ({levels}, value) => levels ? levels.some(l => l.value === value) : typeof value === 'boolean';
/** 새 토큰의 처음 값. 발급하는 사람이 보고 끌 수 있으며, 저장된 값이 빠졌을 때의 기본값이 아니다. */
export const newScope = () => ({ internet:false, accounts:'*', ...Object.fromEntries(PERMISSIONS.map(({field, initial = true}) => [field, initial])) });
/** 형식에 맞는 값만 읽는다. 나머지는 꺼짐이다. */
export const readPermissions = saved => Object.fromEntries(PERMISSIONS.map(p =>
  [p.field, isPermission(p, saved[p.field]) ? saved[p.field] : p.levels ? p.levels[0].value : false]));
export const permissionLabels = row => PERMISSIONS.map(({field, label, levels}) =>
  levels ? levels.find(l => l.value === row[field])?.shown : row[field] && label).filter(Boolean);

/** 토큰과 API 키는 이름으로 짝을 짓는다. 대소문자는 구분하지 않는다. */
export const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
