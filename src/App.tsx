import React, { useEffect, useState, useMemo, useRef } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User as FirebaseUser,
} from 'firebase/auth';
import { collection, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db, googleProvider, testConnection } from './firebase';
import { AuthUser, AuthStatus, Workbook, Tab, RecordItem, SearchResult } from './types';
import { UnauthorizedView } from './components/UnauthorizedView';
import { UnauthenticatedView } from './components/UnauthenticatedView';
import { Drawer } from './components/Drawer';
import { NotesModal } from './components/NotesModal';
import { TableView } from './components/TableView';
import { AdminPanel } from './components/AdminPanel';
import { LoadingScreen } from './components/LoadingScreen';
import { TeamPicker } from './components/TeamPicker';
import { TEAMS, teamPointer, type TeamId } from './utils/teams';
import { registerOrUpdateMember } from './utils/adminManagementRest';
import { MAIN_ADMIN_EMAIL } from './utils/accessPayloads';
import { defaultSearchScope } from './utils/searchScope';
import { tabLabel } from './utils/tabLabel';
import { formatChangedFieldNames } from './utils/kbUpdateItems';
import { fetchSession, fetchActiveKb } from './utils/session';
import { createPointerWatcher } from './utils/pointerWatcher';
import {
  splitHeader,
  isCritical,
  displayCaseNumber,
  recordDisplayTitle,
  descValue,
  searchRecords,
  tableRowMatches,
  primaryValue,
  normalize,
  esc,
} from './utils/kbUtils';
import {
  Search,
  Sun,
  Moon,
  BookOpen,
  LogOut,
  FolderOpen,
  Check,
  ChevronRight,
  ChevronDown,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';

const THEME_KEY = 'kb-theme';
const BOOTSTRAP_EMAIL = MAIN_ADMIN_EMAIL;

function updateItemDescription(item: any): { tabName: string; summary: string } {
  const compactSummary = (value: string) => {
    const changed = value.match(/^Changed:\s*([\s\S]*)$/);
    if (!changed) return value;
    const suffix = changed[1].match(/\s+and (\d+) more\.?$/);
    const body = changed[1].replace(/\s+and \d+ more\.?$/, '').replace(/[.]\s*$/, '');
    const fields = body.split(/,\s*/).filter(Boolean);
    return `Changed: ${formatChangedFieldNames(fields)}${suffix ? ` and ${suffix[1]} more` : ''}`;
  };
  if (item.tabName) {
    const summary = String(item.summary || '');
    return { tabName: String(item.tabName), summary: compactSummary(summary) };
  }
  const summary = String(item.summary || '');
  const changedIn = summary.match(/^Changed in (.+?):\s*([\s\S]*)$/);
  if (changedIn) return { tabName: changedIn[1], summary: compactSummary(`Changed: ${changedIn[2]}`) };
  const tabItem = String(item.title || '').match(/^(?:New tab added|Tab removed|Display updated):\s*(.+)$/);
  if (tabItem) return { tabName: tabItem[1], summary };
  const legacy = summary.match(/^([^:]+):\s*([\s\S]*)$/);
  return legacy ? { tabName: legacy[1], summary: compactSummary(`Changed: ${legacy[2]}`) } : { tabName: '', summary };
}

function updateItemTitle(item: any): string {
  return String(item.title || 'Knowledge Base change').replace(/\brow-(\d+)\b/gi, 'Row $1');
}

function splitUpdateTitle(title: string): { prefix: string; name: string } {
  const match = title.match(/^([^:]+):\s*(.+)$/);
  return match ? { prefix: `${match[1]}:`, name: match[2] } : { prefix: '', name: title };
}

function groupUpdateItems(items: any[]) {
  const groups: { key: string; tabName: string; items: { item: any; summary: string }[] }[] = [];
  for (const item of items) {
    const description = updateItemDescription(item);
    const tabName = description.tabName || 'General updates';
    const key = description.tabName || '__general';
    let group = groups.find(candidate => candidate.key === key);
    if (!group) {
      group = { key, tabName, items: [] };
      groups.push(group);
    }
    group.items.push({ item, summary: description.summary });
  }
  return groups;
}

function playUpdateChime() {
  try {
    const AudioContextClass = window.AudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    if (context.state === 'suspended') void context.resume().catch(() => {});
    const now = context.currentTime;
    [880, 1174.66].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = now + index * 0.11;
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.075, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.34);
    });
    window.setTimeout(() => { void context.close(); }, 600);
  } catch {
    // The browser may block audio until the user interacts with the page.
  }
}

export default function App() {
  // Theme state
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === 'dark' || stored === 'light') return stored;
    } catch {}
    return 'light';
  });

  // Auth state
  const [authStatus, setAuthStatus] = useState<AuthStatus>('loading');
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [unauthorizedEmail, setUnauthorizedEmail] = useState<string>('');
  const [unauthorizedReason, setUnauthorizedReason] = useState<string>('unauthorized_domain');
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string>('');
  const [kbError, setKbError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);

  // Admin Modal
  const [adminPanelOpen, setAdminPanelOpen] = useState<boolean>(false);

  // KB data state
  const [workbook, setWorkbook] = useState<Workbook | null>(null);
  const [teamId, setTeamId] = useState<TeamId | null>(null);
  const teamRef = useRef<TeamId | null>(null);
  const [activeTabIdx, setActiveTabIdx] = useState<number>(0);
  const [kbLoading, setKbLoading] = useState<boolean>(false);

  // Interactive filtering state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [scopeField, setScopeField] = useState<string>('ALL');
  const [userTabScopes, setUserTabScopes] = useState<Record<number, string>>({});
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const [activeComplaintType, setActiveComplaintType] = useState<string | null>(null);
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const [openRecord, setOpenRecord] = useState<RecordItem | null>(null);
  const [notesOpen, setNotesOpen] = useState<boolean>(false);
  const [kbUpdates, setKbUpdates] = useState<any[]>([]);
  const [acknowledgedUpdateIds, setAcknowledgedUpdateIds] = useState<string[]>([]);
  const [updateNoticesReady, setUpdateNoticesReady] = useState(false);
  const [acknowledgementsReady, setAcknowledgementsReady] = useState(false);
  const [savingAcknowledgement, setSavingAcknowledgement] = useState(false);
  const [expandedUpdateVersion, setExpandedUpdateVersion] = useState<string | null>(null);
  const [expandedUpdateGroup, setExpandedUpdateGroup] = useState<string | null>(null);
  const updateNoticesLoadedRef = useRef(false);

  // Toast state
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Apply theme to document element
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {}
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => (prev === 'dark' ? 'light' : 'dark'));
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(current => (current === msg ? null : current));
    }, 2500);
  };

  // Test connection to Firestore on boot as required by skill
  useEffect(() => {
    testConnection();
  }, []);

  // Latest values for callbacks that outlive a render (live sync, retries)
  const workbookRef = useRef<Workbook | null>(null);
  const userRef = useRef<AuthUser | null>(null);
  const activeTabIdxRef = useRef<number>(0);
  const startSessionRef = useRef<((u: FirebaseUser) => Promise<void>) | null>(null);
  useEffect(() => { workbookRef.current = workbook; }, [workbook]);
  useEffect(() => { userRef.current = currentUser; }, [currentUser]);
  useEffect(() => { activeTabIdxRef.current = activeTabIdx; }, [activeTabIdx]);

  // Loads the active KB with retries. When refreshing after a live update the current tab is kept.
  const loadKb = async (fbUser: FirebaseUser, opts: { keepTab: boolean; announce: boolean }): Promise<boolean> => {
    const loadingTeam = teamRef.current;
    if (!loadingTeam) return false;
    setKbError(null);
    if (!opts.announce) setKbLoading(true);
    const result = await fetchActiveKb({ getToken: (force) => fbUser.getIdToken(force) }, loadingTeam);
    if (teamRef.current !== loadingTeam) return false;
    if (!opts.announce) setKbLoading(false);
    if (!result.ok) {
      if (!workbookRef.current) setKbError(result.message); // only surface when there is nothing to show
      else console.warn('KB refresh failed, keeping the current version:', result.message);
      return false;
    }
    const kb = result.data;
    const previousName = opts.keepTab ? workbookRef.current?.tabs[activeTabIdxRef.current]?.name : undefined;
    setWorkbook({ tabs: kb.tabs as Tab[], fileName: kb.fileName, versionId: kb.versionId, isSample: !!kb.isSample });
    let idx = previousName ? kb.tabs.findIndex((t: Tab) => t.name === previousName) : -1;
    if (idx < 0) idx = kb.tabs.findIndex((t: Tab) => /customer\s*complaints?/i.test(t.name));
    setActiveTabIdx(idx >= 0 ? idx : 0);
    if (opts.announce) showToast('Knowledge base updated to the latest version');
    return true;
  };

  // Verifies the session. Only an explicit verdict (wrong domain / blocked) shows a restricted screen.
  // Temporary problems are retried and then shown as a neutral "try again" screen.
  const runSession = async (fbUser: FirebaseUser) => {
    setAuthError(null);
    setAuthStatus(prev => (prev === 'authorized' ? prev : 'loading'));
    const session = await fetchSession({ getToken: (force) => fbUser.getIdToken(force) });

    if (session.kind === 'denied') {
      setAuthStatus('unauthorized');
      setUnauthorizedEmail(session.email || fbUser.email || '');
      setUnauthorizedReason(session.reason);
      setCurrentUser(null);
      setWorkbook(null);
      return;
    }
    if (session.kind === 'error') {
      console.error('Session verification failed:', session.message);
      setSessionError(session.message);
      setAuthStatus('error');
      return;
    }

    const email = (fbUser.email || '').trim().toLowerCase();
    setCurrentUser(session.user);
    setAuthStatus('authorized');

    try {
      const idToken = await fbUser.getIdToken();
      if (email === BOOTSTRAP_EMAIL.toLowerCase()) {
        fetch('/api/auth/bootstrap', {
          method: 'POST',
          headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
        }).catch(err => console.warn('[BOOTSTRAP NOTICE]', err));
      }
      // Automatic member self-registration for company users
      if (email.endsWith('@breadfast.com')) {
        registerOrUpdateMember(idToken, email, session.user.name || fbUser.displayName || 'Breadfast Employee')
          .catch(e => console.warn('Member registration notice:', e));
      }
    } catch (e) {
      console.warn('Post-login notice:', e);
    }

    if (teamRef.current) await loadKb(fbUser, { keepTab: false, announce: false });
  };
  startSessionRef.current = runSession;

  const retrySession = () => {
    const u = auth.currentUser;
    if (u) void startSessionRef.current?.(u);
  };

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser: FirebaseUser | null) => {
      setAuthError(null);
      if (!fbUser) {
        setAuthStatus('unauthenticated');
        setCurrentUser(null);
        setWorkbook(null);
        teamRef.current = null;
        setTeamId(null);
        (window as any).__getAuthToken = null;
        return;
      }
      (window as any).__getAuthToken = () => fbUser.getIdToken();
      await startSessionRef.current?.(fbUser);
    });
    return () => unsubscribe();
  }, []);

  // Live sync: the knowledge base and the user's role update without a manual refresh.
  useEffect(() => {
    if (authStatus !== 'authorized' || !currentUser?.email || !teamId) return;
    const fbUser = auth.currentUser;
    if (!fbUser) return;
    const email = currentUser.email.trim().toLowerCase();
    const isMain = currentUser.role === 'Main Admin';
    const cleanups: Array<() => void> = [];

    const watcher = createPointerWatcher({
      // Live listener on the tiny pointer document: instant, and almost free in reads.
      subscribe: (onData, onError) =>
        onSnapshot(doc(db, ...teamPointer(teamId).split('/') as [string, string]), snap => onData(snap.exists() ? snap.data() : null), onError),
      // Fallback (listener unavailable): one cheap pointer read.
      fetchPointer: async () => {
        try {
          const token = await fbUser.getIdToken();
          const res = await fetch(`/api/kb/pointer?team=${teamId}`, { headers: { Authorization: `Bearer ${token}` } });
          if (!res.ok) return undefined;
          const j = await res.json();
          return j.activeVersionId ? j : null;
        } catch {
          return undefined;
        }
      },
      onChange: meta => {
        const nextId: string | null = meta?.activeVersionId || null;
        window.dispatchEvent(new CustomEvent('kb-pointer-changed', { detail: { versionId: nextId } }));
        const cur = workbookRef.current;
        if (!cur) return;
        const changed = nextId ? cur.versionId !== nextId : !cur.isSample;
        if (changed) void loadKb(fbUser, { keepTab: true, announce: true });
      },
      // If the rules start refusing this account (for example it was just blocked), re-check the session.
      onPermissionDenied: () => { void startSessionRef.current?.(fbUser); },
      isVisible: () => document.visibilityState === 'visible',
    });
    watcher.start();
    cleanups.push(() => watcher.stop());

    const onVisible = () => { if (document.visibilityState === 'visible') void watcher.checkNow(); };
    const onOnline = () => { void watcher.checkNow(true); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    cleanups.push(() => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    });

    // Role changes (Admin granted or removed) appear immediately.
    if (!isMain && email.endsWith('@breadfast.com')) {
      const unsub = onSnapshot(
        doc(db, 'admins', email),
        snap => {
          const nextRole: 'Admin' | 'User' = snap.exists() ? 'Admin' : 'User';
          const u = userRef.current;
          if (u && u.role !== 'Main Admin' && u.role !== nextRole) {
            setCurrentUser({ ...u, role: nextRole });
            showToast(nextRole === 'Admin' ? 'You now have Admin access' : 'Your Admin access was removed');
          }
        },
        err => console.warn('Role listener notice:', (err as any)?.code || err)
      );
      cleanups.push(unsub);
    }

    return () => cleanups.forEach(fn => fn());
  }, [authStatus, currentUser?.email, teamId]);

  // Each version keeps its own immutable announcement; acknowledgements belong only to this user.
  useEffect(() => {
    if (authStatus !== 'authorized' || !currentUser?.uid) {
      setKbUpdates([]);
      setAcknowledgedUpdateIds([]);
      setUpdateNoticesReady(false);
      setAcknowledgementsReady(false);
      updateNoticesLoadedRef.current = false;
      return;
    }
    setUpdateNoticesReady(false);
    setAcknowledgementsReady(false);
    updateNoticesLoadedRef.current = false;
    const updateUnsub = onSnapshot(collection(db, 'kbUpdates'), snapshot => {
      setKbUpdates(snapshot.docs.map(item => ({ id: item.id, ...item.data() })));
      if (!updateNoticesLoadedRef.current) {
        if (!snapshot.metadata.fromCache) {
          updateNoticesLoadedRef.current = true;
          setUpdateNoticesReady(true);
        }
      } else if (snapshot.docChanges().some(change => change.type === 'added' && (change.doc.data().teamId || 'chatting') === teamId)) {
        playUpdateChime();
      }
    }, error => console.warn('KB update notice listener:', error.code || error.message));
    const ackUnsub = onSnapshot(collection(db, 'kbUpdateAcks', currentUser.uid, 'versions'), snapshot => {
      setAcknowledgedUpdateIds(snapshot.docs.map(item => item.id));
      if (!snapshot.metadata.fromCache) setAcknowledgementsReady(true);
    }, error => console.warn('KB update acknowledgement listener:', error.code || error.message));
    return () => { updateUnsub(); ackUnsub(); };
  }, [authStatus, currentUser?.uid, teamId]);

  const pendingKBUpdates = authStatus === 'authorized' && currentUser?.uid && updateNoticesReady && acknowledgementsReady ? kbUpdates
    .filter(update => teamId && (update.teamId || 'chatting') === teamId && !acknowledgedUpdateIds.includes(update.id) && Array.isArray(update.items) && update.items.length > 0)
    .sort((a, b) => String(a.publishedAt || '').localeCompare(String(b.publishedAt || ''))) : [];
  const visibleKBUpdate = pendingKBUpdates[0];
  const updateGroups = visibleKBUpdate ? groupUpdateItems(visibleKBUpdate.items) : [];
  const openUpdateGroup = expandedUpdateVersion === visibleKBUpdate?.id
    ? expandedUpdateGroup
    : updateGroups[0]?.key || null;
  const namedTabCount = updateGroups.filter(group => group.key !== '__general').length;
  const acknowledgeKBUpdate = async () => {
    if (!visibleKBUpdate || !currentUser || savingAcknowledgement) return;
    setSavingAcknowledgement(true);
    try {
      await setDoc(doc(db, 'kbUpdateAcks', currentUser.uid, 'versions', visibleKBUpdate.id), { acknowledgedAt: new Date().toISOString() });
      setAcknowledgedUpdateIds(ids => ids.includes(visibleKBUpdate.id) ? ids : [...ids, visibleKBUpdate.id]);
    } catch (error) {
      console.error('Could not save KB update acknowledgement:', error);
      showToast('Could not save acknowledgement. Please try again.');
    } finally {
      setSavingAcknowledgement(false);
    }
  };

  // Close the Administration Center if the user stops being an Admin while it is open
  const hasAdminRole = currentUser?.role === 'Admin' || currentUser?.role === 'Main Admin';
  useEffect(() => {
    if (adminPanelOpen && !hasAdminRole) setAdminPanelOpen(false);
  }, [hasAdminRole, adminPanelOpen]);

  const handleSignIn = async () => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: any) {
      console.error('Google sign-in error:', err);
      if (err.code !== 'auth/popup-closed-by-user') {
        setAuthError(err.message || 'Failed to sign in with Google');
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut(auth);
      setAuthStatus('unauthenticated');
      setCurrentUser(null);
      setWorkbook(null);
    } catch (err: any) {
      console.error('Sign-out error:', err);
    }
  };

  // Active tab derived values
  const activeTab = useMemo<Tab | null>(() => {
    if (!workbook || !workbook.tabs[activeTabIdx]) return null;
    return workbook.tabs[activeTabIdx];
  }, [workbook, activeTabIdx]);

  const activeKB = activeTab?.kb || null;
  const tabIsTable = activeTab ? (activeTab.kind !== 'cases' || activeTab.view === 'table') : false;

  // Apply default search scope ("Complaint Type") or user's saved choice per tab
  useEffect(() => {
    if (!activeTab) return;
    if (userTabScopes[activeTabIdx] !== undefined) {
      setScopeField(userTabScopes[activeTabIdx]);
      return;
    }
    const defKey = defaultSearchScope(activeTab);
    if (defKey && activeTab.kb?.fieldOrder) {
      const idx = activeTab.kb.fieldOrder.findIndex(f => f.key === defKey);
      if (idx !== -1) {
        setScopeField(String(idx));
        return;
      }
    }
    setScopeField('ALL');
  }, [activeTab, activeTabIdx, userTabScopes]);

  // Filtered search records
  const searchResults: SearchResult[] = useMemo(() => {
    if (!activeKB || tabIsTable) return [];
    return searchRecords(activeKB, searchQuery, scopeField, activeSection, activeComplaintType);
  }, [activeKB, tabIsTable, searchQuery, scopeField, activeSection, activeComplaintType]);

  // Table matches count
  const tableMatchesCount = useMemo(() => {
    if (!activeTab || !tabIsTable) return 0;
    return tableRowMatches(activeTab, searchQuery).length;
  }, [activeTab, tabIsTable, searchQuery]);

  // Distinct category sections
  const sectionsList = useMemo(() => {
    if (!activeKB) return [];
    const seen: Record<string, boolean> = {};
    const list: string[] = [];
    activeKB.records.forEach(r => {
      if (!seen[r._section]) {
        seen[r._section] = true;
        list.push(r._section);
      }
    });
    return list;
  }, [activeKB]);

  const complaintTypesFor = (section: string) => {
    if (!activeKB) return [];
    const seen: Record<string, boolean> = {};
    const out: string[] = [];
    activeKB.records.forEach(r => {
      if (r._section === section) {
        const ct = primaryValue(r, activeKB);
        if (ct && !seen[ct]) {
          seen[ct] = true;
          out.push(ct);
        }
      }
    });
    return out;
  };

  const toggleSection = (sec: string) => {
    setExpandedSections(prev => ({ ...prev, [sec]: !prev[sec] }));
    if (activeSection === sec && !activeComplaintType) {
      setActiveSection(null);
    } else {
      setActiveSection(sec);
      setActiveComplaintType(null);
    }
  };

  const selectComplaintType = (sec: string, ct: string) => {
    setActiveSection(sec);
    setActiveComplaintType(prev => (prev === ct ? null : ct));
  };

  const highlightMatch = (text: string, q: string) => {
    if (!q) return esc(text);
    const norm = normalize(text);
    const nq = normalize(q);
    let out = '';
    let i = 0;
    while (true) {
      const idx = norm.indexOf(nq, i);
      if (idx === -1) {
        out += esc(text.slice(i));
        break;
      }
      out += esc(text.slice(i, idx)) + '<mark>' + esc(text.slice(idx, idx + nq.length)) + '</mark>';
      i = idx + nq.length;
    }
    return out;
  };

  // Top bar component
  const renderTopBar = (loading = false) => {
    const count = tabIsTable ? tableMatchesCount : searchResults.length;
    const isAdminUser = currentUser?.role === 'Admin' || currentUser?.role === 'Main Admin';

    return (
      <header className="topbar">
        {/* Brand */}
        <div className="brand">
          <div className="brand-mark"><img src={`${import.meta.env.BASE_URL}breadfast-mark.png`} alt="Breadfast logo" /></div>
          <div className="brand-text">
            <div className="flex items-center gap-2">
              <b>Breadfast KB</b>
              {workbook?.isSample && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200 border border-amber-300 dark:border-amber-700 whitespace-nowrap">
                  Sample data - not a published version
                </span>
              )}
            </div>
            <span>CASE REFERENCE</span>
          </div>
        </div>

        {/* Search Bar */}
        {authStatus === 'authorized' && activeKB && (
          <div className="search-wrap">
            <div className="search-box">
              <Search className="w-4 h-4 text-[var(--muted-2)] shrink-0" />
              <input
                id="searchInput"
                type="text"
                placeholder="Search cases, scripts, refund rules, SLAs…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                autoComplete="off"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="btn ghost !p-1 text-xs"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Scope select */}
            {!tabIsTable && (
              <select
                className="scope-select"
                value={scopeField}
                onChange={e => {
                  const val = e.target.value;
                  setUserTabScopes(prev => ({ ...prev, [activeTabIdx]: val }));
                  setScopeField(val);
                }}
              >
                <option value="ALL">All fields</option>
                {activeKB.fieldOrder.map((f, i) => (
                  <option key={f.key} value={String(i)}>
                    {splitHeader(f.key).en}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

        {/* Match Count Pill */}
        {authStatus === 'authorized' && activeKB && (
          <div className="count-pill">
            {count} {count === 1 ? 'match' : 'matches'}
          </div>
        )}

        {/* Action Controls */}
        <div className="topbar-actions">
          {/* Admin Center Button (Visible only to Admin / Main Admin) */}
          {!loading && teamId && authStatus === 'authorized' && isAdminUser && (
            <button
              onClick={() => setAdminPanelOpen(true)}
              className="btn primary text-xs !py-1.5 !px-3 font-bold"
              title="Open Administration Center"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Admin Center</span>
            </button>
          )}

          {/* Theme toggle */}
          <button
            onClick={toggleTheme}
            className="btn ghost !p-2 rounded-lg"
            title="Switch light / dark theme"
            aria-label="Switch theme"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {/* Important Notes */}
          {!loading && authStatus === 'authorized' && activeKB && activeKB.importantNotes.length > 0 && (
            <button
              onClick={() => setNotesOpen(true)}
              className="btn ghost"
              title="View important notes for this sheet"
            >
              <BookOpen className="w-4 h-4" />
              <span>Notes</span>
            </button>
          )}

          {/* User Profile & Sign Out */}
          {!loading && authStatus === 'authorized' && currentUser && (
            <div className="flex items-center gap-2 pl-2 border-l border-[var(--line)]">
              <div className="hidden sm:flex flex-col text-right leading-tight">
                <span className="font-bold text-xs text-[var(--text)] truncate max-w-[140px]">
                  {currentUser.name || currentUser.email}
                </span>
                <span className={`text-[9px] font-mono uppercase font-bold tracking-wider ${
                  currentUser.role === 'Main Admin'
                    ? 'text-amber-600 dark:text-amber-400'
                    : currentUser.role === 'Admin'
                    ? 'text-[var(--accent)]'
                    : 'text-[var(--muted-2)]'
                }`}>
                  {currentUser.role}
                </span>
              </div>
              <button
                onClick={handleSignOut}
                className="btn ghost text-xs text-[var(--muted)] hover:text-[var(--red)]"
                title="Sign out"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Sign Out</span>
              </button>
            </div>
          )}
        </div>
      </header>
    );
  };

  // Render based on Authentication State
  if (authStatus === 'loading' || (authStatus === 'authorized' && teamId && kbLoading && !workbook)) {
    return (
      <div className="app-root">
        {renderTopBar(true)}
        <LoadingScreen title="Preparing your knowledge base" detail="Gathering the latest cases and guidance" />
      </div>
    );
  }

  if (authStatus === 'unauthenticated') {
    return (
      <div className="app-root">
        {renderTopBar()}
        <UnauthenticatedView
          onSignIn={handleSignIn}
          isLoading={isSigningIn}
          errorMessage={authError}
        />
      </div>
    );
  }

  if (authStatus === 'error') {
    return (
      <div className="app-root">
        {renderTopBar()}
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-3">
          <p className="text-base font-semibold">We could not verify your access right now</p>
          <p className="text-sm text-[var(--muted)] max-w-md">
            This is usually a temporary connection problem. It does not mean your access was removed.
          </p>
          <p className="text-xs font-mono text-[var(--muted)] max-w-md break-words">{sessionError}</p>
          <div className="flex gap-2 mt-2">
            <button
              onClick={retrySession}
              className="px-4 py-2 rounded-lg text-sm font-semibold"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              Try again
            </button>
            <button
              onClick={handleSignOut}
              className="px-4 py-2 rounded-lg text-sm font-semibold border border-[var(--line)]"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (authStatus === 'unauthorized') {
    return (
      <div className="app-root">
        {renderTopBar()}
        <UnauthorizedView
          email={unauthorizedEmail}
          name={currentUser?.name}
          reason={unauthorizedReason}
          onSignOut={handleSignOut}
        />
      </div>
    );
  }

  // Authorized state: Full KB rendering
  if (!teamId) return <div className="app-root">{renderTopBar()}<TeamPicker onSelect={id => {
    teamRef.current = id;
    setKbLoading(true);
    setTeamId(id);
    const user = auth.currentUser;
    if (user) void loadKb(user, { keepTab: false, announce: false });
  }} /></div>;

  if (!kbLoading && !workbook && kbError) return <div className="app-root">{renderTopBar(true)}
    <main className="team-picker"><h1>Could not load this team's knowledge base</h1><p className="text-sm text-[var(--muted)]">{kbError}</p>
      <div className="flex gap-3 mt-4"><button className="btn primary" onClick={() => { if (auth.currentUser) void loadKb(auth.currentUser, { keepTab: false, announce: false }); }}>Try again</button>
        <button className="btn ghost" onClick={() => { teamRef.current = null; setTeamId(null); setKbError(null); }}>← Teams</button></div>
    </main></div>;

  if (!kbLoading && workbook && workbook.tabs.length === 0) return <div className="app-root">
    {renderTopBar()}
    <main className="team-picker"><div className="team-picker-heading"><h1>{TEAMS.find(t => t.id === teamId)?.name}</h1>
      <p>No knowledge base has been published for this team yet.</p></div>
      <div className="flex gap-3"><button className="btn ghost" onClick={() => { teamRef.current = null; setTeamId(null); setWorkbook(null); }}>← Teams</button>
      {(currentUser?.role === 'Admin' || currentUser?.role === 'Main Admin') && <button className="btn primary" onClick={() => setAdminPanelOpen(true)}>Open Admin Center</button>}</div>
    </main>
    {currentUser && adminPanelOpen && <AdminPanel teamId={teamId} currentUser={currentUser} onClose={() => setAdminPanelOpen(false)} onShowToast={showToast}
      onWorkbookUpdated={updated => { setWorkbook(updated); setActiveTabIdx(0); }} />}
  </div>;

  return (
    <div className="app-root">
      {renderTopBar()}
      <div className="team-switch"><button className="btn ghost" onClick={() => {
        teamRef.current = null; setTeamId(null); setWorkbook(null); setKbError(null); setKbLoading(false);
        setAdminPanelOpen(false); setActiveSection(null); setActiveComplaintType(null); setSearchQuery('');
      }}>← Teams</button><span>{TEAMS.find(t => t.id === teamId)?.name}</span></div>

      {/* Tabs Bar */}
      {workbook && workbook.tabs.length > 0 && (
        <div className="tabbar" role="tablist">
          {workbook.tabs.map((tab, idx) => (
            <button
              key={idx}
              className={`tab ${idx === activeTabIdx ? 'active' : ''}`}
              onClick={() => {
                if (idx !== activeTabIdx) setSearchQuery('');
                setActiveTabIdx(idx);
                setActiveSection(null);
                setActiveComplaintType(null);
                setExpandedSections({});
                setOpenRecord(null);
              }}
              role="tab"
              aria-selected={idx === activeTabIdx}
              title={tabLabel(tab.name, idx)}
            >
              {tabLabel(tab.name, idx)}
            </button>
          ))}
        </div>
      )}

      {/* Body Layout */}
      <div className="body-layout">
        {/* Sidebar (shown only for cases tabs) */}
        {!tabIsTable && activeKB && (
          <aside className="sidebar">
            <div className="sidebar-title">Categories</div>
            {sectionsList.map(sec => {
              const count = activeKB.records.filter(r => r._section === sec).length;
              const isOpen = Boolean(expandedSections[sec]);
              const crit = isCritical(sec);
              const isActiveSec = activeSection === sec;

              return (
                <div key={sec} className="sec">
                  <button
                    className={`sec-head ${isActiveSec ? 'active' : ''}`}
                    onClick={() => toggleSection(sec)}
                  >
                    <span className={`sec-stripe ${crit ? 'critical' : ''}`} />
                    <ChevronRight
                      className={`chev ${isOpen ? 'open' : ''} w-3 h-3`}
                    />
                    <span className="sec-name">{sec || 'General Cases'}</span>
                    <span className="sec-count">{count}</span>
                  </button>

                  {isOpen && (
                    <div className="sub-list">
                      {complaintTypesFor(sec).map(ct => {
                        const isCtActive = activeComplaintType === ct && isActiveSec;
                        return (
                          <button
                            key={ct}
                            className={`sub-item ${isCtActive ? 'active' : ''}`}
                            onClick={() => selectComplaintType(sec, ct)}
                          >
                            {ct}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {activeKB.importantNotes.length > 0 && (
              <div className="mt-4 pt-3 border-t border-[var(--line)]">
                <button className="notes-btn" onClick={() => setNotesOpen(true)}>
                  💡 Important Notes
                </button>
              </div>
            )}
          </aside>
        )}

        {/* Main Content Area */}
        <main className="main-content">
          {kbLoading && workbook && (
            <LoadingScreen compact title="Preparing your knowledge base" detail="Gathering the latest cases and guidance" />
          )}

          {!kbLoading && !workbook && kbError && (
            <div className="text-center py-12">
              <p className="text-sm font-semibold mb-1">Could not load the knowledge base</p>
              <p className="text-xs font-mono text-[var(--muted)] mb-3 break-words">{kbError}</p>
              <button
                onClick={() => { const u = auth.currentUser; if (u) void loadKb(u, { keepTab: false, announce: false }); }}
                className="px-4 py-2 rounded-lg text-sm font-semibold"
                style={{ background: 'var(--accent)', color: '#fff' }}
              >
                Try again
              </button>
            </div>
          )}

          {!kbLoading && activeTab && (
            <>
              {/* View Switcher for cases tab */}
              {activeTab.kind === 'cases' && (
                <div className="viewsw">
                  <button
                    className={activeTab.view !== 'table' ? 'on' : ''}
                    onClick={() => {
                      activeTab.view = 'smart';
                      setActiveSection(null);
                      setActiveComplaintType(null);
                      setWorkbook({ ...workbook! });
                    }}
                  >
                    Cards
                  </button>
                  <button
                    className={activeTab.view === 'table' ? 'on' : ''}
                    onClick={() => {
                      activeTab.view = 'table';
                      setActiveSection(null);
                      setActiveComplaintType(null);
                      setWorkbook({ ...workbook! });
                    }}
                  >
                    Table
                  </button>
                </div>
              )}

              {/* Table View Rendering */}
              {tabIsTable ? (
                <TableView
                  tab={activeTab}
                  query={searchQuery}
                  onActivateTabByName={targetName => {
                    const idx = workbook?.tabs.findIndex(
                      t => t.name.trim().toLowerCase() === targetName.trim().toLowerCase()
                    );
                    if (idx !== undefined && idx >= 0 && idx !== activeTabIdx) {
                      setSearchQuery('');
                      setActiveTabIdx(idx);
                    }
                  }}
                />
              ) : (
                /* Cards View Rendering */
                <div>
                  {/* Active Filter Chips */}
                  {(activeSection || activeComplaintType) && (
                    <div className="active-filters">
                      {activeSection && (
                        <div className="filter-chip">
                          <span>{activeSection}</span>
                          <button
                            onClick={() => {
                              setActiveSection(null);
                              setActiveComplaintType(null);
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      )}
                      {activeComplaintType && (
                        <div className="filter-chip">
                          <span>{activeComplaintType}</span>
                          <button onClick={() => setActiveComplaintType(null)}>✕</button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Empty search results */}
                  {searchResults.length === 0 ? (
                    <div className="text-center py-16 text-[var(--muted)]">
                      <FolderOpen className="w-10 h-10 mx-auto mb-2 opacity-40" />
                      <h2 className="text-base font-bold text-[var(--text)] mb-1">No matching cases</h2>
                      <p className="text-xs">Try different search keywords or clear the category filter.</p>
                    </div>
                  ) : (
                    /* Cards Grid */
                    <div className="cards-grid">
                      {searchResults.map(item => {
                        const rec = item.rec;
                        const crit = isCritical(rec._section);
                        const title = recordDisplayTitle(rec, activeKB);
                        const desc = descValue(rec, activeKB);

                        return (
                          <button
                            key={rec._row}
                            className={`card ${crit ? 'critical' : ''}`}
                            onClick={() => setOpenRecord(rec)}
                          >
                            <div className="card-top">
                              <span className="card-section">
                                {rec._section.replace(/\s*\(Critical\)/i, '') || 'General'}
                              </span>
                              <span className="card-tag">#{String(displayCaseNumber(rec, activeKB?.records)).padStart(3, '0')}</span>
                            </div>

                            <div className="card-title">{title}</div>

                            {desc && <div className="card-desc">{desc}</div>}

                            {item.matchKey && (
                              <div className="card-match">
                                <b>{splitHeader(item.matchKey).en}</b>
                                <span
                                  dangerouslySetInnerHTML={{
                                    __html: highlightMatch(item.snippet || '', searchQuery),
                                  }}
                                />
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Case Details Drawer */}
      <Drawer
        record={openRecord}
        kb={activeKB}
        onClose={() => setOpenRecord(null)}
        onShowToast={showToast}
      />

      {/* Important Notes Modal */}
      <NotesModal
        isOpen={notesOpen}
        notes={activeKB?.importantNotes || []}
        onClose={() => setNotesOpen(false)}
      />

      {visibleKBUpdate && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="kb-update-title" className="kb-update-dialog w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--panel)] shadow-2xl">
            <div className="border-b border-[var(--line)] bg-[var(--accent-dim)]/60 px-6 py-5">
              <div className="mb-2 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-[var(--accent)]"><Sparkles className="h-5 w-5" /><span className="text-[11px] font-bold uppercase tracking-[0.16em]">Knowledge Base update</span></div>
              </div>
              <h2 id="kb-update-title" className="text-xl font-bold text-[var(--text)]">{visibleKBUpdate.title || 'Knowledge Base updated'}</h2>
              <p className="mt-1 text-xs text-[var(--muted)]">{visibleKBUpdate.fileName} · {new Date(visibleKBUpdate.publishedAt).toLocaleDateString()}</p>
              <p className="mt-2 text-xs font-medium text-[var(--muted)]">{namedTabCount ? `${namedTabCount} ${namedTabCount === 1 ? 'tab' : 'tabs'}` : 'General updates'} · {visibleKBUpdate.items.length} {visibleKBUpdate.items.length === 1 ? 'change' : 'changes'}</p>
            </div>
            <div className="max-h-[55vh] overflow-y-auto p-5">
              <div className="flex flex-wrap gap-2 border-b border-[var(--line)] pb-3" aria-label="Changed tabs">
                {updateGroups.map(group => {
                  const isOpen = openUpdateGroup === group.key;
                  return <button key={group.key} type="button" aria-expanded={isOpen} aria-controls={`kb-update-group-${encodeURIComponent(group.key)}`} onClick={() => { setExpandedUpdateVersion(visibleKBUpdate.id); setExpandedUpdateGroup(isOpen ? null : group.key); }} className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${isOpen ? 'border-[var(--accent)]/40 bg-[var(--accent-dim)] text-[var(--accent)]' : 'border-[var(--line)] bg-[var(--panel)] text-[var(--muted)] hover:bg-[var(--accent-dim)]/50'}`}>
                    <span className="font-bold">{group.tabName}</span><span className="rounded-full bg-black/5 px-1.5 py-0.5 text-[10px] font-semibold dark:bg-white/10">{group.items.length}</span><ChevronDown className={`h-3.5 w-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                  </button>;
                })}
              </div>
              {updateGroups.map(group => openUpdateGroup === group.key && (
                <div id={`kb-update-group-${encodeURIComponent(group.key)}`} key={group.key} className="space-y-2 pt-3">
                  {group.items.map(({ item, summary }, index) => (
                    <article key={`${item.id || item.title}-${index}`} className="rounded-xl border border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
                      <h3 className="text-sm font-semibold text-[var(--text)]">{(() => { const title = splitUpdateTitle(updateItemTitle(item)); return <>{title.prefix && <span>{title.prefix} </span>}<span className="font-bold text-[var(--accent)]">{title.name}</span></>; })()}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">{(() => { const changed = summary.match(/^Changed:\s*(.+)$/); return changed ? <><span>Changed: </span><strong className="font-bold text-[var(--text)]">{changed[1]}</strong></> : summary; })()}</p>
                    </article>
                  ))}
                </div>
              ))}
            </div>
            <div className="flex justify-end border-t border-[var(--line)] p-4">
              <button type="button" onClick={() => void acknowledgeKBUpdate()} disabled={savingAcknowledgement} className="btn primary inline-flex items-center gap-2 disabled:cursor-wait disabled:opacity-60"><Check className="h-4 w-4" />{savingAcknowledgement ? 'Saving…' : 'Acknowledged'}</button>
            </div>
          </section>
        </div>
      )}

      {/* Admin Panel Modal */}
      {currentUser && adminPanelOpen && (
        <AdminPanel
          teamId={teamId}
          currentUser={currentUser}
          onClose={() => setAdminPanelOpen(false)}
          onShowToast={showToast}
          onWorkbookUpdated={(updatedWb) => {
            setWorkbook(updatedWb);
            setActiveTabIdx(0);
            setActiveSection(null);
            setActiveComplaintType(null);
          }}
        />
      )}

      {/* Toast notification */}
      {toastMessage && (
        <div className="toast show" role="status">
          <Check className="w-4 h-4 text-[var(--green)]" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
