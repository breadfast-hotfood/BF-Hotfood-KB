import assert from 'node:assert/strict';
import type { Tab, Workbook } from '../src/types';
import { createKBUpdateItems, formatChangedFieldNames } from '../src/utils/kbUpdateItems';

const cell = (v: string) => ({ v, l: '', rs: 1, cs: 1 });
function caseTab(name: string, id: string, ticketTree: string): Tab {
  return {
    name, kind: 'cases', view: 'smart', skip: {}, grid: [],
    kb: {
      importantNotes: [], primaryKey: 'Case', descKey: 'Ticket Tree', fieldOrder: [], hasGroup: false, hasSections: false,
      records: [{ _section: '', _row: 2, fields: { Case: id, 'Ticket Tree': ticketTree } }],
    },
  };
}
const workbook = (tabs: Tab[]): Workbook => ({ fileName: 'test.xlsx', tabs, isSample: false });

{
  const current = workbook([caseTab('Complaints', 'Rotten', 'Old tree')]);
  const addedTab = caseTab('Added Sheet', 'Case 1', 'One');
  addedTab.kb.records.push({ _section: '', _row: 3, fields: { Case: 'Case 2', 'Ticket Tree': 'Two' } });
  const next = workbook([
    caseTab('Complaints', 'Rotten', 'New tree'),
    addedTab,
  ]);
  const items = createKBUpdateItems(current, next);
  const addedTabItems = items.filter(item => item.id === 'tab-added:added sheet');
  assert.equal(addedTabItems.length, 1, 'a newly added sheet is one announcement, regardless of its row count');
  const caseChange = items.find(item => item.id.startsWith('case-updated:'))!;
  assert.equal(caseChange.summary, 'Changed: Ticket Tree');
  assert.ok(!caseChange.summary.includes('New tree'), 'change summaries contain field labels, not cell values');
  console.log('✓ a new sheet is one item and case changes name the changed field without exposing its value');
}

{
  const oldTab: Tab = {
    name: 'KPIs', kind: 'table', view: 'table', skip: {},
    grid: [[cell('Name'), cell('Ticket Tree')], [cell('Accuracy'), cell('Old content')]],
    kb: { importantNotes: [], primaryKey: '', descKey: '', fieldOrder: [], records: [] },
  };
  const newTab: Tab = {
    ...oldTab,
    grid: [[cell('Name'), cell('Ticket Tree')], [cell('Accuracy'), cell('New content')]],
  };
  const item = createKBUpdateItems(workbook([oldTab]), workbook([newTab]))[0];
  assert.equal(item.summary, 'Changed: Ticket Tree');
  assert.ok(!item.summary.includes('New content'));
  console.log('✓ table updates report the column heading, not the changed cell text');
}

{
  const label = formatChangedFieldNames(["Customer's Handling Scripts (Examples) أمثلة تقدر تصيغها بطريقتك", 'Ticket Tree']);
  assert.equal(label, "Customer's Handling Scripts (Examples), Ticket Tree");
  console.log('✓ long bilingual field labels are shortened while retaining their English heading');
}

console.log('All KB update item tests passed.');
