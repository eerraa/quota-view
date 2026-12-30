// 한 요청의 데이터 흐름. 장부에 번호를 매기고 저장하는 일은 순수 판정 함수 밖에서 한다.
import { readNotes } from './account-notes.mjs';
import { accountRows } from './account-rows.mjs';
import { classifyAccounts, DEFAULT_THRESHOLDS } from './account-state.mjs';
import { AliasBook, identifyAccounts } from './alias-book.mjs';
import { SourceFiles } from './source-files.mjs';
import { authorizeAccounts } from './viewer-access.mjs';

export class QuotaReader {
  constructor({ dataDir, aliases, clock = Date.now, thresholds = DEFAULT_THRESHOLDS, labels = {}, ...paths }) {
    Object.assign(this, { dataDir, aliases, clock, thresholds, labels });
    this.files = new SourceFiles(paths);
  }

  read() {
    const now = this.clock(), staleMs = this.thresholds.sourceStaleMinutes * 60_000;
    const input = this.files.read(now, staleMs);
    const identified = identifyAccounts(accountRows(input), this.aliases.aliasFor);
    const accounts = classifyAccounts(identified, { now, thresholds: this.thresholds, labels: this.labels });
    this.aliases.flush();
    return { source: input.source, accounts, routes: input.activity?.routes ?? null, clients: input.activity?.clients ?? null, now };
  }

  /** @param {'details'|'t3'|'hub'} output 어느 응답에 쓸 값인지. 그 응답에 적을 수 있는 값만 돌려준다. */
  readFor(viewer, output) {
    const { source, accounts, routes, clients, now } = this.read();
    const view = authorizeAccounts(accounts, viewer, {
      output, now, routes, clients, aliases: this.aliases.book.map,
      readNotes: () => readNotes(this.dataDir), readUsage: () => this.files.readUsage(),
    });
    return { source, ...view, now, name: viewer.name, thresholds: this.thresholds };
  }
}

export function openQuotaReader(dataDir, settings, clock) {
  return new QuotaReader({ ...settings, dataDir, clock, aliases: AliasBook.ensure(dataDir, { writable: true }) });
}
