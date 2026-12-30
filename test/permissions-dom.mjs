// 관리 페이지가 만드는 체크박스와 목록을 검사한다. 레이아웃과 브라우저 이벤트는 ui-check가 맡는다.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { PERMISSIONS } from '../src/permissions.mjs';
import { createRegistry } from '../src/viewer-ops.mjs';

const [home, field, enabled] = process.argv.slice(2);
const extra = PERMISSIONS.find(p => p.field === field);
const client = new URL('../public/manage.js', import.meta.url).href;
const permissions = new URL('../src/permissions.mjs', import.meta.url).href;
// 실제 관리 서버처럼 브라우저의 상대 import를 공용 권한 모듈로 연결한다.
registerHooks({resolve(specifier, context, next) {
  return context.parentURL === client && specifier === './permissions.mjs'
    ? {url:permissions, shortCircuit:true} : next(specifier, context);
}});

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  setAttribute() {}
  contains() { return false; }
  querySelectorAll() { return []; }
  *walk() { yield this; for (const child of this.children) yield* child.walk(); }
}
const html = readFileSync(new URL('../public/manage.html', import.meta.url), 'utf8');
const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([,id]) => [id, new Element()]));
globalThis.document = { getElementById:id => ids.get(id), createElement:tag => new Element(tag),
  querySelector:() => ({content:'fixture', remove(){}}), querySelectorAll:() => [], addEventListener(){} };
globalThis.history = {replaceState(){}};
globalThis.window = {addEventListener(){}};
globalThis.setTimeout = globalThis.setInterval = () => 0;
const listing = {...createRegistry(home).list(), names:[], catalog:[], dashboardPort:0};
globalThis.fetch = async (_url, options) => ({ok:true, status:200, json:async () =>
  JSON.parse(options.body).action === 'list' ? listing : {slots:[]} });

await import(client);
await new Promise(setImmediate);
const form = [...ids.get('permissions').walk()];
assert.ok(form.some(n => n.tag === 'input' && n.type === 'checkbox' && n.id === extra.id));
assert.ok(form.some(n => n.textContent === extra.label));
const desk = ids.get('rows').children.find(row => [...row.walk()].some(n => n.tag === 'b' && n.textContent === 'Desk'));
const summary = [...desk.walk()].find(n => n.className === 'shows');
assert.equal([...summary.walk()].some(n => n.textContent?.includes(extra.label)), enabled === 'on');
