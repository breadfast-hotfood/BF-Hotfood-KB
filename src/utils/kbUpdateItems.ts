import type { Workbook, Tab, RecordItem } from '../types';

export interface KBUpdateItem {
  id: string;
  title: string;
  summary: string;
  tabName?: string;
}

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const tabKey = (tab: Tab) => clean(tab.name).toLocaleLowerCase();
const recordKey = (tab: Tab, record: RecordItem) => {
  const key = tab.kb?.primaryKey || Object.keys(record.fields || {})[0] || '';
  return clean(record.fields?.[key]).toLocaleLowerCase();
};

function conciseFieldName(value: string): string {
  const field = clean(value);
  if (field.length <= 48) return field;
  const latinParts = field.match(/\p{Script=Latin}[\p{Script=Latin}\p{Number}\s&'’(),./-]*/gu)?.map(clean).filter(Boolean) || [];
  const englishLabel = clean(latinParts.join(' / '));
  if (englishLabel && englishLabel.length <= 64) return englishLabel;
  return `${field.slice(0, 45).trimEnd()}…`;
}

export function formatChangedFieldNames(fields: string[]): string {
  const shown = fields.slice(0, 4).map(conciseFieldName).filter(Boolean);
  const extraCount = Math.max(0, fields.length - shown.length);
  return `${shown.join(', ')}${extraCount ? ` and ${extraCount} more` : ''}`;
}

function caseItems(oldTab: Tab, newTab: Tab): KBUpdateItem[] {
  const oldRecords = oldTab.kb?.records || [];
  const newRecords = newTab.kb?.records || [];
  const oldMap = new Map<string, RecordItem>();
  const newMap = new Map<string, RecordItem>();
  oldRecords.forEach(record => { const key = recordKey(oldTab, record); if (key) oldMap.set(key, record); });
  newRecords.forEach(record => { const key = recordKey(newTab, record); if (key) newMap.set(key, record); });
  const labelKey = newTab.kb?.primaryKey || oldTab.kb?.primaryKey;
  const results: KBUpdateItem[] = [];

  for (const [key, record] of newMap) {
    const previous = oldMap.get(key);
    const title = clean(record.fields?.[labelKey] || key);
    if (!previous) {
      results.push({ id: `case-added:${tabKey(newTab)}:${key}`, title: `New case: ${title}`, tabName: newTab.name, summary: 'Added to this tab.' });
      continue;
    }
    const changed = [...new Set([...Object.keys(previous.fields || {}), ...Object.keys(record.fields || {})])]
      .filter(field => clean(previous.fields?.[field]) !== clean(record.fields?.[field]));
    if (clean(previous._section) !== clean(record._section)) changed.push('Section');
    if (changed.length) {
      results.push({
        id: `case-updated:${tabKey(newTab)}:${key}`,
        title: `Updated: ${title}`,
        tabName: newTab.name,
        summary: `Changed: ${formatChangedFieldNames(changed)}`,
      });
    }
  }
  for (const [key, record] of oldMap) {
    if (!newMap.has(key)) {
      const title = clean(record.fields?.[labelKey] || key);
      results.push({ id: `case-removed:${tabKey(oldTab)}:${key}`, title: `Removed: ${title}`, tabName: oldTab.name, summary: 'Removed from this tab.' });
    }
  }
  return results;
}

function tableItems(oldTab: Tab, newTab: Tab): KBUpdateItem[] {
  const oldGrid = oldTab.grid || [];
  const newGrid = newTab.grid || [];
  const width = Math.max(oldGrid[0]?.length || 0, newGrid[0]?.length || 0);
  const headers = newGrid[0] || oldGrid[0] || [];
  const results: KBUpdateItem[] = [];
  const rows = Math.max(oldGrid.length, newGrid.length);
  for (let r = 1; r < rows; r++) {
    const before = oldGrid[r] || [];
    const after = newGrid[r] || [];
    const changed = Array.from({ length: width }, (_, c) => c).filter(c => clean(before[c]?.v) !== clean(after[c]?.v) || clean(before[c]?.l) !== clean(after[c]?.l));
    if (!changed.length) continue;
    const identity = clean(after[0]?.v || before[0]?.v) || `Row ${r + 1}`;
    const status = !oldGrid[r] ? 'New row' : !newGrid[r] ? 'Removed row' : 'Updated row';
    results.push({
      id: `table-row:${tabKey(newTab)}:row-${r + 1}`,
      title: `${status}: ${identity}`,
      tabName: newTab.name,
      summary: `Changed: ${formatChangedFieldNames(changed.slice(0, 4).map(c => clean(headers[c]?.v) || `Column ${c + 1}`))}${changed.length > 4 ? ` and ${changed.length - 4} more` : ''}`,
    });
  }
  return results;
}

/** Produces a concise, selectable summary. A newly added sheet is deliberately one item. */
export function createKBUpdateItems(current: Workbook | null, next: Workbook): KBUpdateItem[] {
  const usableCurrent = current?.isSample ? null : current;
  const oldTabs = new Map((usableCurrent?.tabs || []).map(tab => [tabKey(tab), tab] as const));
  const nextTabs = new Map(next.tabs.map(tab => [tabKey(tab), tab] as const));
  const items: KBUpdateItem[] = [];

  for (const tab of next.tabs) {
    const key = tabKey(tab);
    const oldTab = oldTabs.get(key);
    if (!oldTab) {
      items.push({ id: `tab-added:${key}`, title: 'New tab added', tabName: tab.name, summary: 'This sheet is now available in the Knowledge Base.' });
    } else if (tab.kind === 'table' || oldTab.kind === 'table') {
      items.push(...tableItems(oldTab, tab));
    } else {
      items.push(...caseItems(oldTab, tab));
      const oldLayout = JSON.stringify({ order: oldTab.kb?.fieldOrder, primaryKey: oldTab.kb?.primaryKey, descKey: oldTab.kb?.descKey, hasGroup: oldTab.kb?.hasGroup, hasSections: oldTab.kb?.hasSections });
      const newLayout = JSON.stringify({ order: tab.kb?.fieldOrder, primaryKey: tab.kb?.primaryKey, descKey: tab.kb?.descKey, hasGroup: tab.kb?.hasGroup, hasSections: tab.kb?.hasSections });
      if (oldLayout !== newLayout) items.push({ id: `tab-layout:${key}`, title: 'Display updated', tabName: tab.name, summary: 'The layout or information shown here has changed.' });
    }
  }
  for (const [key, tab] of oldTabs) {
    if (!nextTabs.has(key)) items.push({ id: `tab-removed:${key}`, title: 'Tab removed', tabName: tab.name, summary: 'This sheet is no longer in the Knowledge Base.' });
  }

  const oldNotes = (usableCurrent?.tabs || []).flatMap(t => (t.kb?.importantNotes || []).map(note => `${tabKey(t)}:${clean(note)}`));
  const nextNotes = next.tabs.flatMap(t => oldTabs.has(tabKey(t)) ? (t.kb?.importantNotes || []).map(note => `${tabKey(t)}:${clean(note)}`) : []);
  if (oldNotes.join('\n') !== nextNotes.join('\n')) {
    items.push({ id: 'important-notes-updated', title: 'Important notes updated', summary: 'Important notes have changed in the Knowledge Base.' });
  }
  return items;
}
