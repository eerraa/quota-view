// 로컬 관리 창에서만 사용한다. 표준 입력으로 전달하고 응답에서 허용한 필드만 읽는다.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { InputError } from './viewer-ops.mjs';

const errors = new Map(Object.entries({
  input:'OpenAI 관리자 키와 등록 위치를 확인하세요.',
  annotation:'메모는 160자까지 입력하세요.',
  private_text:'메모에 API 키나 토큰, 계정 ID로 보이는 값은 저장할 수 없습니다.',
  balance:'잔액을 달러 단위 숫자로 입력하세요. 소수점 아래 6자리까지 가능합니다.',
  auth:'OpenAI가 인증을 거부했습니다. 키의 유효성을 확인하세요.',
  projects:'프로젝트 목록 읽기 권한이 필요합니다.',
  keys:'프로젝트 API 키 목록 읽기 권한이 필요합니다.',
  images:'이미지 사용량 읽기 권한이 필요합니다.',
  cost:'비용 읽기 권한이 필요합니다.',
  limited:'OpenAI 요청 한도에 도달했습니다. 잠시 후 다시 확인하세요.',
  unmatched:'일치하는 키가 없습니다. 조직과 CPA의 활성 OpenAI 키를 확인하세요. 여러 키와 일치할 때도 연결하지 않습니다.',
  no_keys:'CPA의 활성 OpenAI 연결을 확인할 수 없습니다. CPA 실행 상태와 API 주소를 확인하세요.',
  duplicate:'이미 등록된 키 또는 연결입니다. 해당 항목의 교체를 이용하세요.',
  network:'OpenAI에 연결할 수 없습니다. 잠시 후 다시 시도하세요.',
  format:'응답 형식을 확인할 수 없어 집계를 중단했습니다.',
  request:'OpenAI가 조회 요청을 거부했습니다. 조직과 권한을 확인하세요.',
  busy:'다른 수집 작업이 진행 중입니다. 잠시 후 다시 시도하세요.',
  changed:'등록 상태가 바뀌었습니다. 새로고침 후 다시 시도하세요.',
  local:'저장소를 열 수 없습니다. 설치 상태와 Windows 자격 증명 관리자를 확인하세요.',
}));
const message = code => errors.get(code) ?? errors.get('local');

function invoke(home, data) {
  const program = fileURLToPath(new URL('./openai_usage.py',import.meta.url));
  const {pythonPath} = JSON.parse(readFileSync(path.join(home,'install.json'),'utf8'));
  if (!path.isAbsolute(pythonPath)) throw new InputError(message('local'));
  return new Promise((resolve,reject) => {
    const proc = spawn(pythonPath, ['-I','-B',program,home], {
      cwd:path.dirname(program), windowsHide:true, stdio:['pipe','pipe','ignore'], timeout:90000,
    });
    let out='';
    const fail=()=>reject(new InputError(message('local')));
    proc.on('error',fail);
    proc.stdin.on('error',fail);
    proc.stdout.setEncoding('utf8').on('data',chunk=>{out+=chunk; if(out.length>32768)proc.kill();});
    proc.on('close',code=>{
      if (code!==0) return fail();
      try {resolve(JSON.parse(out));} catch {fail();}
    });
    proc.stdin.end(JSON.stringify(data));
  });
}

export async function reporting(home, input, run=invoke) {
  const action = input.action.slice('openai-'.length);
  if (!['list','save','refresh','remove','annotate'].includes(action)) throw new InputError(message('input'));
  const {slot, replace} = input;
  if (action!=='list' && (!Number.isInteger(slot) || slot<1 || slot>8 || typeof replace!=='boolean'))
    throw new InputError(message('input'));
  const data = {action,slot,replace};
  if (action==='annotate' || (replace && ['save','remove'].includes(action))) {
    if (!replace || typeof input.modified!=='string' || !/^\d{1,20}$/.test(input.modified)) throw new InputError(message('changed'));
    data.modified=input.modified;
  }
  if (action==='save' || action==='annotate') {
    if (input.balance!==undefined) {
      if (typeof input.balance!=='string' || input.balance.length>18) throw new InputError(message('balance'));
      data.balance=input.balance;
    }
    if (input.note!==undefined || action==='annotate') {
      if (typeof input.note!=='string') throw new InputError(message('annotation'));
      data.note=input.note;
    }
  }
  if (action==='save') {
    if (typeof input.secret!=='string' || !/^sk-admin-[a-zA-Z0-9_-]{12,1100}$/.test(input.secret)) throw new InputError(message('input'));
    data.secret=input.secret;
  }
  const result = await run(home,data);
  if (result.error) throw new InputError(message(result.error));
  if (action!=='list') return {ok:result.ok===true};
  return {slots: result.slots.map(s=>({
    balance:Number.isFinite(s.balance?.usd) && Number.isSafeInteger(s.balance?.recordedAt)
      ? {usd:s.balance.usd,recordedAt:s.balance.recordedAt} : null,
    note:s.note ?? '', modified:s.modified ?? null,
    slot:Number(s.slot), matched:Number(s.matched), at:s.at ? Number(s.at) : null, checked:s.checked ? Number(s.checked) : null,
    error:s.error ? message(s.error) : null,
  }))};
}
