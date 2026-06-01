// ====================================================================
// CONFIG (these values come from localStorage after first setup)
// ====================================================================
let config = {
  repo: 'rajatsingh249/pavenow-funnel',
  token: '',
  branch: 'main',
  filePath: 'data.json',
};
let editorName = '';

// ====================================================================
// DATA MODEL
// ====================================================================
let currentData = null;        // currently displayed data
let currentSha = null;         // SHA of the file on GitHub at last load
let isDirty = false;           // local edits not yet committed
let selected = null;           // { type, id } — selected node/flow
let expandedPoint = null;
let addingTo = null;
let isAdminMode = false;       // admin mode session state (resets on refresh)

const COLORS = { mk: '#2d8a6f', sl: '#b56930', rk: '#8a3950', out: '#555555' };
const COLORS_LIGHT = { mk: '#a8d4c4', sl: '#dbb597', rk: '#c89aa8', out: '#aaaaaa' };

const DEFAULT_TEAM = ['Mateusz F', 'Paulina C', 'Urszula Z', 'Alan K', 'Jakub C', 'Jakub S', 'Jacek W', 'Piotr W'];

// Status normalization: map legacy statuses to current set
// Current set: proposed, running, scaleup, kill
function normalizeStatus(s) {
  if (!s) return 'proposed';
  const v = String(s).toLowerCase();
  if (v === 'measured') return 'scaleup';
  if (v === 'killed') return 'kill';
  if (['proposed', 'running', 'scaleup', 'kill'].includes(v)) return v;
  return 'proposed';
}

function statusLabel(s) {
  const v = normalizeStatus(s);
  return { proposed: 'Proposed', running: 'Running', scaleup: 'Scale up', kill: 'Kill' }[v] || 'Proposed';
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

// ====================================================================
// PASSWORD HASHING (SHA-256)
// ====================================================================
async function hashPassword(pw) {
  const buf = new TextEncoder().encode(pw);
  const hashBuf = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ====================================================================
// ADMIN MODE
// ====================================================================
async function toggleAdmin() {
  if (isAdminMode) {
    isAdminMode = false;
    document.getElementById('app-root').classList.remove('admin-mode');
    document.getElementById('admin-toggle-btn').textContent = 'Admin';
    toast('Admin mode off');
    renderAll();
    return;
  }
  if (!currentData) {
    toast('Load data first', true);
    return;
  }
  if (!currentData.admin_password_hash) {
    // First-time setup
    if (!confirm('No admin password is set yet. Set one now? (Anyone with the page password could do this — make sure you trust this moment.)')) return;
    const pw = prompt('Set admin password (used for structural changes):');
    if (!pw || pw.length < 4) { toast('Password too short', true); return; }
    const pw2 = prompt('Confirm password:');
    if (pw !== pw2) { toast('Passwords do not match', true); return; }
    currentData.admin_password_hash = await hashPassword(pw);
    isAdminMode = true;
    document.getElementById('app-root').classList.add('admin-mode');
    document.getElementById('admin-toggle-btn').textContent = 'Exit admin';
    markDirty();
    toast('Admin password set. Save to commit it to GitHub.');
    renderAll();
    return;
  }
  const pw = prompt('Admin password:');
  if (!pw) return;
  const hash = await hashPassword(pw);
  if (hash !== currentData.admin_password_hash) {
    toast('Wrong password', true);
    return;
  }
  isAdminMode = true;
  document.getElementById('app-root').classList.add('admin-mode');
  document.getElementById('admin-toggle-btn').textContent = 'Exit admin';
  toast('Admin mode on');
  renderAll();
}

async function changeAdminPassword() {
  if (!isAdminMode) { toast('Enter admin mode first', true); return; }
  const newPw = prompt('New admin password:');
  if (!newPw || newPw.length < 4) { toast('Password too short', true); return; }
  const confirm2 = prompt('Confirm new password:');
  if (newPw !== confirm2) { toast('Passwords do not match', true); return; }
  currentData.admin_password_hash = await hashPassword(newPw);
  markDirty();
  toast('Password changed. Save to commit to GitHub.');
}

async function hardRefreshCDN() {
  if (!isAdminMode) { toast('Admin only', true); return; }
  if (!confirm('Purge jsDelivr cache so the latest app.js and app.css load immediately?\\n\\nUse this after pushing code updates to GitHub. Normally jsDelivr refreshes within ~10 minutes on its own.')) return;
  try {
    // Trigger jsDelivr purge — note: requires fetching the purge URL
    await fetch('https://purge.jsdelivr.net/gh/rajatsingh249/dashboard-toolkit-app@main/app.js', { mode: 'no-cors' });
    await fetch('https://purge.jsdelivr.net/gh/rajatsingh249/dashboard-toolkit-app@main/app.css', { mode: 'no-cors' });
    toast('Cache purge triggered. Hard-reload the page (Ctrl+Shift+R or Cmd+Shift+R) to see latest code.');
  } catch (e) {
    toast('Purge failed — try hard-reload (Ctrl+Shift+R)', true);
  }
}

// ====================================================================
// TEAM MANAGEMENT
// ====================================================================
function getTeamMembers() {
  if (currentData && Array.isArray(currentData.team_members) && currentData.team_members.length > 0) {
    return currentData.team_members;
  }
  return DEFAULT_TEAM;
}

function openTeamManager() {
  if (!isAdminMode) { toast('Admin only', true); return; }
  const members = getTeamMembers();
  showModal(`
    <div class="modal-head">
      <h2>Manage team members</h2>
      <button class="modal-close" onclick="closeModal()">×</button>
    </div>
    <div style="font-size:12px;color:var(--ink-soft);margin-bottom:12px">
      These names appear in the "Owner" dropdown when adding points. Removing a name doesn't affect existing points — their owner stays as it was.
    </div>
    <div id="team-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px">
      ${members.map((m, i) => `
        <div style="display:flex;gap:8px;align-items:center;background:var(--bg);padding:6px 10px;border-radius:5px">
          <input class="form-input" data-team-idx="${i}" value="${escapeHtml(m)}" style="flex:1">
          <button class="danger" onclick="removeTeamMember(${i})">Remove</button>
        </div>
      `).join('')}
    </div>
    <div style="display:flex;gap:6px;margin-bottom:12px">
      <input class="form-input" id="new-team-name" placeholder="Add a new name" style="flex:1">
      <button onclick="addTeamMember()">Add</button>
    </div>
    <div class="form-actions">
      <button onclick="closeModal()">Cancel</button>
      <button class="primary" onclick="saveTeamChanges()">Save changes</button>
    </div>
  `);
}

function addTeamMember() {
  const input = document.getElementById('new-team-name');
  const name = input.value.trim();
  if (!name) return;
  if (!currentData.team_members) currentData.team_members = [...getTeamMembers()];
  if (currentData.team_members.includes(name)) { toast('Already on the list', true); return; }
  currentData.team_members.push(name);
  openTeamManager();
}

function removeTeamMember(idx) {
  if (!confirm('Remove this person from the team list? (Their existing points stay attributed to them.)')) return;
  if (!currentData.team_members) currentData.team_members = [...getTeamMembers()];
  currentData.team_members.splice(idx, 1);
  openTeamManager();
}

function saveTeamChanges() {
  // Read current values from inputs
  const inputs = document.querySelectorAll('[data-team-idx]');
  const updated = [];
  inputs.forEach(inp => {
    const name = inp.value.trim();
    if (name) updated.push(name);
  });
  currentData.team_members = updated;
  markDirty();
  closeModal();
  renderAll();
  toast('Team list updated. Save to commit.');
}

function defaultData() {
  return {
    version: 1,
    last_updated: new Date().toISOString(),
    admin_password_hash: '',
    team_members: [...DEFAULT_TEAM],
    paths: [
      {
        id: 'path_paid', name: 'Paid ads', color: 'mk', lane: 'marketing',
        subchannels: [
          { id: 'sub_sem', name: 'Google SEM' },
          { id: 'sub_meta', name: 'Meta ads' },
          { id: 'sub_li', name: 'LinkedIn ads' },
        ],
        stages: [
          { id: 'st1', name: 'Impression' },
          { id: 'st2', name: 'Website click' },
          { id: 'st3', name: 'Form filled (1F)' },
        ],
      },
      {
        id: 'path_organic', name: 'Organic', color: 'mk', lane: 'marketing',
        subchannels: [
          { id: 'sub_seo', name: 'SEO / blog' },
          { id: 'sub_social', name: 'IG / LinkedIn organic' },
          { id: 'sub_comm', name: 'Communities' },
        ],
        stages: [
          { id: 'st1', name: 'Impression' },
          { id: 'st2', name: 'Website click' },
          { id: 'st3', name: 'Form filled (1F)' },
        ],
      },
      {
        id: 'path_comp', name: 'Comparison platforms', color: 'mk', lane: 'marketing',
        subchannels: [
          { id: 'sub_loando', name: 'Loando' },
          { id: 'sub_rankomat', name: 'Rankomat' },
          { id: 'sub_kredytomat', name: 'Kredytomat' },
        ],
        stages: [
          { id: 'st1', name: 'Listed / visible' },
          { id: 'st2', name: 'Profile click' },
          { id: 'st3', name: 'Form filled (1F)' },
        ],
      },
      {
        id: 'path_react', name: 'Email reactivation', color: 'mk', lane: 'marketing',
        subchannels: [
          { id: 'sub_dropoff', name: 'Dropoff sequence' },
          { id: 'sub_dormant', name: 'Dormant nurture' },
        ],
        stages: [
          { id: 'st1', name: 'Email sent' },
          { id: 'st2', name: 'Email engaged' },
          { id: 'st3', name: 'Form filled (1F)' },
        ],
      },
      {
        id: 'path_brokers', name: 'Broker channel', color: 'sl', lane: 'sales',
        subchannels: [
          { id: 'sub_brs', name: 'BRS network' },
          { id: 'sub_helikon', name: 'Helikon network' },
          { id: 'sub_small', name: 'Small brokers' },
        ],
        stages: [
          { id: 'st1', name: 'New broker signed' },
          { id: 'st2', name: 'Onboarded' },
          { id: 'st3', name: 'Active (≥1 case)' },
          { id: 'st4', name: 'Form filled (1F)' },
        ],
      },
      {
        id: 'path_direct', name: 'Direct outreach', color: 'sl', lane: 'sales',
        subchannels: [
          { id: 'sub_cold', name: 'Cold (Jakub S)' },
          { id: 'sub_grants', name: 'Grant list (Jakub C)' },
        ],
        stages: [
          { id: 'st1', name: 'Contact identified' },
          { id: 'st2', name: 'First touch' },
          { id: 'st3', name: 'Engaged' },
          { id: 'st4', name: 'Form filled (1F)' },
        ],
      },
    ],
    convergence: [
      { id: 'conv_1f', name: '1F filled (merged)', color: 'rk', size: 'xl' },
      { id: 'conv_2f', name: '2F filled', color: 'rk', size: 'l' },
      { id: 'conv_approved', name: 'Risk approved', color: 'rk', size: 'm' },
      { id: 'conv_funded', name: 'Funded / NPD', color: 'out', size: 's' },
    ],
    pointsByNode: {
      'sub_social': [{
        id: 'pt_seed1', dir: '+', title: 'Switched IG to 10-sec reels',
        owner: 'Ula', status: 'running', hypothesis: 'Reels reach should be ~3x images',
        evidence: '', created: new Date().toISOString().slice(0, 10),
      }],
      'sub_sem': [{
        id: 'pt_seed2', dir: '-', title: 'Ad budget cut from 50K to 30K PLN',
        owner: 'Paulina', status: 'running', hypothesis: '',
        evidence: '', created: new Date().toISOString().slice(0, 10),
      }],
      'conv_approved': [{
        id: 'pt_seed3', dir: '+', title: 'Tier 2 second-look at +3-5pp pricing',
        owner: 'Piotr', status: 'proposed', hypothesis: 'Push approval rate 2% → 4%',
        evidence: '', created: new Date().toISOString().slice(0, 10),
      }],
    },
    pointsByFlow: {},
  };
}

// ====================================================================
// CONFIG / STORAGE
// ====================================================================
function loadConfig() {
  try {
    const raw = localStorage.getItem('pavenow_config');
    if (raw) {
      const parsed = JSON.parse(raw);
      config = { ...config, ...parsed };
    }
  } catch (e) {}
  try {
    editorName = localStorage.getItem('pavenow_editor_name') || '';
  } catch (e) {}
}

function saveConfig() {
  localStorage.setItem('pavenow_config', JSON.stringify(config));
}

function saveEditorName(name) {
  editorName = name;
  localStorage.setItem('pavenow_editor_name', name);
  document.getElementById('editor-name-display').textContent = name || '—';
}

function setEditorName() {
  const current = editorName || '';
  const n = prompt('Your name (shown in commit history):', current);
  if (n && n.trim()) saveEditorName(n.trim());
}

function isConfigured() {
  return config.repo && config.token;
}

function openConfig() {
  showModal(`
    <div class="modal-head">
      <h2>Setup — GitHub connection</h2>
      <button class="modal-close" onclick="closeModal()">×</button>
    </div>
    <div style="font-size:12px;color:var(--ink-soft);margin-bottom:14px;line-height:1.5">
      Connect this page to a GitHub repo. The repo holds <code>data.json</code> (the funnel content) and full version history via commits.<br><br>
      <strong>One-time setup:</strong> create a private repo with a <code>data.json</code> file, then create a fine-grained Personal Access Token with <em>Contents: Read &amp; Write</em> permission scoped only to this repo.
    </div>
    <div class="form-row full">
      <div class="form-field">
        <label class="form-label">Repository (format: username/repo)</label>
        <input class="form-input" id="cfg-repo" value="${escapeHtml(config.repo)}" placeholder="e.g. rajat/pavenow-funnel">
      </div>
    </div>
    <div class="form-row">
      <div class="form-field">
        <label class="form-label">Branch</label>
        <input class="form-input" id="cfg-branch" value="${escapeHtml(config.branch)}" placeholder="main">
      </div>
      <div class="form-field">
        <label class="form-label">File path</label>
        <input class="form-input" id="cfg-filepath" value="${escapeHtml(config.filePath)}" placeholder="data.json">
      </div>
    </div>
    <div class="form-row full">
      <div class="form-field">
        <label class="form-label">Personal access token (fine-grained, contents:read+write)</label>
        <input class="form-input" id="cfg-token" type="password" value="${escapeHtml(config.token)}" placeholder="github_pat_...">
      </div>
    </div>
    <div class="form-row full">
      <div class="form-field">
        <label class="form-label">Your name (shown in commit history)</label>
        <input class="form-input" id="cfg-name" value="${escapeHtml(editorName)}" placeholder="e.g. Paulina">
      </div>
    </div>
    <div class="form-actions">
      <button onclick="closeModal()">Cancel</button>
      <button class="primary" onclick="saveConfigFromModal()">Save & Connect</button>
    </div>
  `);
}

function saveConfigFromModal() {
  config.repo = document.getElementById('cfg-repo').value.trim();
  config.branch = document.getElementById('cfg-branch').value.trim() || 'main';
  config.filePath = document.getElementById('cfg-filepath').value.trim() || 'data.json';
  config.token = document.getElementById('cfg-token').value.trim();
  const name = document.getElementById('cfg-name').value.trim();
  if (name) saveEditorName(name);
  saveConfig();
  closeModal();
  renderSetupBanner();
  loadFromGitHub();
}

function renderSetupBanner() {
  const wrap = document.getElementById('setup-banner-wrap');
  if (!isConfigured()) {
    wrap.innerHTML = `<div class="setup-banner"><strong>Setup needed:</strong> click <strong>⚙ Config</strong> above to connect this page to your GitHub repo. Until then, edits stay in your browser only.</div>`;
  } else if (!editorName) {
    wrap.innerHTML = `<div class="setup-banner"><strong>Tell us your name:</strong> click <strong>change</strong> next to "Editing as —" so your saves are properly attributed in commit history.</div>`;
  } else {
    wrap.innerHTML = '';
  }
}

// ====================================================================
// GITHUB API
// ====================================================================
async function githubGet() {
  if (!isConfigured()) throw new Error('Not configured');
  const url = `https://api.github.com/repos/${config.repo}/contents/${config.filePath}?ref=${config.branch}`;
  const resp = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${config.token}`,
      'Accept': 'application/vnd.github+json',
    },
  });
  if (resp.status === 404) {
    return { sha: null, content: null, notFound: true };
  }
  if (!resp.ok) throw new Error(`GitHub GET failed: ${resp.status} ${await resp.text()}`);
  const json = await resp.json();
  const decoded = decodeURIComponent(escape(atob(json.content.replace(/\n/g, ''))));
  return { sha: json.sha, content: JSON.parse(decoded) };
}

async function githubPut(newContent, sha, message) {
  if (!isConfigured()) throw new Error('Not configured');
  const url = `https://api.github.com/repos/${config.repo}/contents/${config.filePath}`;
  const contentStr = JSON.stringify(newContent, null, 2);
  const b64 = btoa(unescape(encodeURIComponent(contentStr)));
  const body = {
    message,
    content: b64,
    branch: config.branch,
  };
  if (sha) body.sha = sha;
  const resp = await fetch(url, {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${config.token}`,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`GitHub PUT failed: ${resp.status} ${await resp.text()}`);
  return await resp.json();
}

async function githubCommitList() {
  if (!isConfigured()) throw new Error('Not configured');
  const url = `https://api.github.com/repos/${config.repo}/commits?path=${encodeURIComponent(config.filePath)}&sha=${config.branch}&per_page=30`;
  const resp = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${config.token}`,
      'Accept': 'application/vnd.github+json',
    },
  });
  if (!resp.ok) throw new Error(`GitHub commits failed: ${resp.status}`);
  return await resp.json();
}

async function githubGetAtCommit(sha) {
  const url = `https://api.github.com/repos/${config.repo}/contents/${config.filePath}?ref=${sha}`;
  const resp = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${config.token}`,
      'Accept': 'application/vnd.github+json',
    },
  });
  if (!resp.ok) throw new Error(`GitHub get-at-commit failed: ${resp.status}`);
  const json = await resp.json();
  const decoded = decodeURIComponent(escape(atob(json.content.replace(/\n/g, ''))));
  return JSON.parse(decoded);
}

// ====================================================================
// LOAD / SAVE
// ====================================================================
async function loadFromGitHub() {
  if (!isConfigured()) {
    if (!currentData) currentData = defaultData();
    setSyncStatus('local', 'Local only — not connected to GitHub');
    renderAll();
    return;
  }
  setSyncStatus('loading', 'Loading from GitHub…');
  try {
    const { sha, content, notFound } = await githubGet();
    if (notFound) {
      currentData = defaultData();
      currentSha = null;
      isDirty = true;
      setSyncStatus('dirty', 'No data.json found in repo — Save to create it');
      renderAll();
      toast('No file found yet. Click Save to create data.json.');
      return;
    }
    currentData = content;
    currentSha = sha;
    isDirty = false;
    setSyncStatus('synced', `Synced · ${currentData.last_updated ? new Date(currentData.last_updated).toLocaleString() : ''}`);
    renderAll();
  } catch (e) {
    console.error(e);
    setSyncStatus('error', 'Load failed: ' + e.message);
    if (!currentData) currentData = defaultData();
    renderAll();
  }
}

function openSaveDialog() {
  if (!isConfigured()) {
    toast('Configure GitHub first (⚙ Config)', true);
    return;
  }
  if (!editorName) {
    toast('Set your name first', true);
    return;
  }
  if (!isDirty) {
    toast('No unsaved changes');
    return;
  }
  showModal(`
    <div class="modal-head">
      <h2>Save to GitHub</h2>
      <button class="modal-close" onclick="closeModal()">×</button>
    </div>
    <div style="font-size:12px;color:var(--ink-soft);margin-bottom:12px">
      Describe what you changed. This becomes the commit message and appears in version history.
    </div>
    <div class="form-row full">
      <div class="form-field">
        <label class="form-label">What did you change?</label>
        <input class="form-input" id="commit-msg" placeholder="e.g. Added IG reels evidence" autofocus>
      </div>
    </div>
    <div class="form-actions">
      <button onclick="closeModal()">Cancel</button>
      <button class="primary" onclick="doSave()">Save</button>
    </div>
  `);
  setTimeout(() => {
    const el = document.getElementById('commit-msg');
    if (el) el.focus();
  }, 50);
}

async function doSave() {
  const msg = document.getElementById('commit-msg').value.trim() || 'Update funnel data';
  closeModal();
  setSyncStatus('loading', 'Saving to GitHub…');
  try {
    currentData.last_updated = new Date().toISOString();
    currentData.last_editor = editorName;
    const fullMsg = `${msg}\n\nEditor: ${editorName}`;
    const result = await githubPut(currentData, currentSha, fullMsg);
    currentSha = result.content.sha;
    isDirty = false;
    setSyncStatus('synced', `Saved · ${new Date().toLocaleString()}`);
    toast('Saved to GitHub');
  } catch (e) {
    console.error(e);
    if (e.message.includes('409') || e.message.includes('does not match')) {
      setSyncStatus('error', 'Conflict — someone else saved first. Click Refresh, then re-apply your changes.');
      toast('Conflict — refresh and retry', true);
    } else {
      setSyncStatus('error', 'Save failed: ' + e.message);
      toast('Save failed', true);
    }
  }
}

function markDirty() {
  isDirty = true;
  setSyncStatus('dirty', 'You have unsaved changes');
}

function setSyncStatus(state, msg) {
  const dot = document.getElementById('sync-dot');
  dot.className = 'dot ' + state;
  document.getElementById('sync-status').textContent = msg;
}

// ====================================================================
// VERSION HISTORY
// ====================================================================
async function openVersionHistory() {
  if (!isConfigured()) {
    toast('Configure GitHub first', true);
    return;
  }
  showModal(`
    <div class="modal-head">
      <h2>Version history</h2>
      <button class="modal-close" onclick="closeModal()">×</button>
    </div>
    <div id="history-body" style="font-size:12px;color:var(--ink-soft)">Loading…</div>
  `);
  try {
    const commits = await githubCommitList();
    const body = document.getElementById('history-body');
    if (commits.length === 0) {
      body.innerHTML = '<div style="text-align:center;padding:20px;font-style:italic">No commits yet</div>';
      return;
    }
    body.innerHTML = `
      <div style="font-size:11px;color:var(--ink-mute);margin-bottom:10px">Showing last ${commits.length} commits. Click "Load this version" to view it (no save until you click Save again).</div>
      <div class="commit-list">
        ${commits.map(c => {
          const fullMsg = c.commit.message || '';
          const firstLine = fullMsg.split('\n')[0];
          const editorMatch = fullMsg.match(/Editor: (.+)/);
          const editor = editorMatch ? editorMatch[1] : c.commit.author.name;
          const date = new Date(c.commit.author.date).toLocaleString();
          return `
            <div class="commit-item">
              <div class="commit-info">
                <div class="commit-msg">${escapeHtml(firstLine)}</div>
                <div class="commit-meta">${escapeHtml(editor)} · ${escapeHtml(date)} · ${c.sha.slice(0, 7)}</div>
              </div>
              <button onclick="loadVersion('${c.sha}')">Load this version</button>
            </div>
          `;
        }).join('')}
      </div>
    `;
  } catch (e) {
    document.getElementById('history-body').innerHTML = '<div style="color:var(--neg)">Failed to load: ' + escapeHtml(e.message) + '</div>';
  }
}

async function loadVersion(sha) {
  try {
    setSyncStatus('loading', 'Loading version…');
    const content = await githubGetAtCommit(sha);
    if (!confirm('Load this version? Your current unsaved changes will be discarded. To make this version current, click Save afterward.')) {
      setSyncStatus(isDirty ? 'dirty' : 'synced', isDirty ? 'You have unsaved changes' : 'Synced');
      return;
    }
    currentData = content;
    isDirty = true;
    closeModal();
    setSyncStatus('dirty', 'Loaded historical version — Save to make current');
    renderAll();
    toast('Version loaded. Click Save to make it current.');
  } catch (e) {
    toast('Load failed: ' + e.message, true);
  }
}

// ====================================================================
// LAYOUT
// ====================================================================
const NODE_W = 130;
const NODE_H = 24;
const ROW_SPACING = 32;
const TOP_PADDING = 50;
const STAGE_X_START = 40;
const STAGE_X_GAP = 175;
const CONV_X_START_OFFSET = 200;
const CONV_NODE_W = 110;
const CONV_X_GAP = 145;

// Text wrapping config
const CHARS_PER_LINE_LARGE = 16;  // channel + subchannel boxes (font ~13px, w=130)
const CHARS_PER_LINE_STAGE = 18;  // stage pills (font ~10px, w=130)
const CHARS_PER_LINE_CONV = 14;   // convergence boxes (font ~12px, w=110)
const MAX_LINES = 3;              // cap to avoid blow-up
const LINE_HEIGHT_LARGE = 14;
const LINE_HEIGHT_STAGE = 12;
const LINE_HEIGHT_CONV = 14;

let nodeLayout = {};   // nodeId -> { x, y, w, h, color, label, kind, lines }
let flowLayout = {};   // flowId -> { from, to, color }

// Wrap a label into multiple lines, capped at MAX_LINES. Last line truncated with … if needed.
function wrapLabel(text, charsPerLine) {
  if (!text) return [''];
  const words = String(text).split(/\s+/);
  const lines = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if ((current + ' ' + w).length <= charsPerLine) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w;
      if (lines.length >= MAX_LINES) break;
    }
  }
  if (current && lines.length < MAX_LINES) lines.push(current);
  // If we hit cap, truncate last line with ellipsis to cover remaining text
  if (lines.length === MAX_LINES) {
    // Did we consume all words?
    const consumed = lines.join(' ').replace(/\s+/g, ' ').trim();
    const original = words.join(' ').replace(/\s+/g, ' ').trim();
    if (consumed !== original) {
      let last = lines[MAX_LINES - 1];
      if (last.length > charsPerLine - 1) last = last.slice(0, charsPerLine - 1);
      lines[MAX_LINES - 1] = last + '…';
    }
  }
  // Long single words that exceed line width: hard-break
  return lines.map(line => {
    if (line.length <= charsPerLine) return line;
    return line.slice(0, charsPerLine - 1) + '…';
  });
}

function boxHeightFromLines(numLines, kind) {
  if (kind === 'stage') {
    return Math.max(NODE_H - 6, numLines * LINE_HEIGHT_STAGE + 10);
  }
  return Math.max(NODE_H, numLines * LINE_HEIGHT_LARGE + 10);
}

function computeLayout() {
  nodeLayout = {};
  flowLayout = {};

  let currentY = TOP_PADDING + 20;
  let maxStagesAcrossPaths = 0;

  currentData.paths.forEach(p => {
    maxStagesAcrossPaths = Math.max(maxStagesAcrossPaths, p.stages.length);
  });

  const lastStageX = STAGE_X_START + (maxStagesAcrossPaths + 1) * STAGE_X_GAP;
  const convStartX = lastStageX + CONV_X_START_OFFSET;

  currentData.paths.forEach(p => {
    const pathStartY = currentY;

    // PASS 1: For each subchannel in this path, calculate its row height
    // by wrapping its label and all its stage labels, and taking the max
    const rowHeights = [];
    p.subchannels.forEach(sub => {
      const subLines = wrapLabel(sub.name, CHARS_PER_LINE_LARGE);
      const subBoxH = boxHeightFromLines(subLines.length, 'subchannel');
      let maxH = subBoxH;
      p.stages.forEach(st => {
        const stLines = wrapLabel(st.name, CHARS_PER_LINE_STAGE);
        const stBoxH = boxHeightFromLines(stLines.length, 'stage');
        if (stBoxH > maxH) maxH = stBoxH;
      });
      rowHeights.push(maxH);
    });

    // Calculate row Y positions with proper vertical spacing
    const ROW_GAP = 8;  // gap between rows
    const subRowYs = [];
    let yCursor = currentY;
    rowHeights.forEach(h => {
      subRowYs.push(yCursor);
      yCursor += h + ROW_GAP;
    });
    const totalPathHeight = yCursor - currentY - ROW_GAP;

    // Channel node — spans the full height of all its subchannel rows
    const channelLines = wrapLabel(p.name, CHARS_PER_LINE_LARGE);
    const channelBoxH = boxHeightFromLines(channelLines.length, 'channel');
    const channelY = currentY + totalPathHeight / 2 - channelBoxH / 2;
    nodeLayout[p.id] = {
      x: STAGE_X_START, y: channelY,
      w: NODE_W, h: channelBoxH,
      color: p.color, label: p.name,
      lines: channelLines,
      kind: 'channel', pathId: p.id,
    };

    // Subchannels + stages, aligned to the row
    p.subchannels.forEach((sub, idx) => {
      const rowY = subRowYs[idx];
      const rowH = rowHeights[idx];

      const subLines = wrapLabel(sub.name, CHARS_PER_LINE_LARGE);
      nodeLayout[sub.id] = {
        x: STAGE_X_START + STAGE_X_GAP, y: rowY,
        w: NODE_W, h: rowH,
        color: p.color, label: sub.name,
        lines: subLines,
        kind: 'subchannel', pathId: p.id, parent: p.id,
      };
      flowLayout[`${p.id}__to__${sub.id}`] = { from: p.id, to: sub.id, color: p.color };

      let prevId = sub.id;
      p.stages.forEach((st, stIdx) => {
        const nodeId = `${sub.id}__${st.id}`;
        const stX = STAGE_X_START + STAGE_X_GAP * (stIdx + 2);
        const stLines = wrapLabel(st.name, CHARS_PER_LINE_STAGE);
        nodeLayout[nodeId] = {
          x: stX, y: rowY,
          w: NODE_W, h: rowH,
          color: p.color, label: st.name,
          lines: stLines,
          kind: 'stage', pathId: p.id, stageId: st.id, parent: sub.id,
        };
        flowLayout[`${prevId}__to__${nodeId}`] = { from: prevId, to: nodeId, color: p.color };
        prevId = nodeId;
      });

      flowLayout[`${prevId}__to__conv_1f`] = { from: prevId, to: 'conv_1f', color: p.color };
    });

    currentY += totalPathHeight + 24;
  });

  const totalUsableHeight = currentY - TOP_PADDING - 20;
  const midY = TOP_PADDING + 20 + totalUsableHeight / 2;

  const SIZE_MAP = { xl: 220, l: 140, m: 100, s: 70 };
  currentData.convergence.forEach((c, i) => {
    const baseH = SIZE_MAP[c.size] || 80;
    const convLines = wrapLabel(c.name, CHARS_PER_LINE_CONV);
    const h = Math.max(baseH, convLines.length * LINE_HEIGHT_CONV + 20);
    nodeLayout[c.id] = {
      x: convStartX + i * CONV_X_GAP,
      y: midY - h / 2,
      w: CONV_NODE_W, h,
      color: c.color,
      label: c.name,
      lines: convLines,
      kind: 'convergence',
      convIdx: i,
    };
    if (i > 0) {
      const prev = currentData.convergence[i - 1];
      flowLayout[`${prev.id}__to__${c.id}`] = {
        from: prev.id, to: c.id,
        color: c.color,
      };
    }
  });

  const totalH = Math.max(currentY + 80, midY + 200);
  const totalW = convStartX + currentData.convergence.length * CONV_X_GAP + CONV_NODE_W + 60;
  return { totalH, totalW };
}

// ====================================================================
// RENDER FUNNEL
// ====================================================================
function renderSankey() {
  const svg = document.getElementById('sankey');
  if (!currentData) {
    svg.innerHTML = '';
    return;
  }
  const { totalH, totalW } = computeLayout();
  svg.setAttribute('viewBox', `0 0 ${totalW} ${totalH}`);
  svg.style.minWidth = Math.max(totalW, 1200) + 'px';

  let parts = [];

  // Stage column headers — generic markers above path columns
  const maxStages = currentData.paths.reduce((m, p) => Math.max(m, p.stages.length), 0);
  parts.push(`<text class="stage-header" x="${STAGE_X_START}" y="22">Channel</text>`);
  parts.push(`<text class="stage-header" x="${STAGE_X_START + STAGE_X_GAP}" y="22">Sub-channel</text>`);
  for (let i = 0; i < maxStages; i++) {
    parts.push(`<text class="stage-header" x="${STAGE_X_START + STAGE_X_GAP * (i + 2)}" y="22">Stage ${i + 1}</text>`);
  }

  // FLOWS
  Object.entries(flowLayout).forEach(([flowId, flow]) => {
    const from = nodeLayout[flow.from];
    const to = nodeLayout[flow.to];
    if (!from || !to) return;

    const x1 = from.x + from.w;
    const y1 = from.y + from.h / 2;
    const x2 = to.x;
    const y2 = to.y + to.h / 2;
    const dx = (x2 - x1) * 0.5;
    const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

    const flowPoints = (currentData.pointsByFlow && currentData.pointsByFlow[flowId]) || [];
    const isSel = selected && selected.type === 'flow' && selected.id === flowId;
    const isDimmed = selected && !isSel && !isFlowRelatedToSelection(flowId);

    const baseWidth = 4;
    const width = isSel ? baseWidth + 2 : baseWidth;
    const opacity = isDimmed ? 0.06 : 0.4;
    const color = COLORS[flow.color] || flow.color;

    parts.push(`<path d="${path}" class="flow-path${isSel ? ' selected' : ''}${isDimmed ? ' dimmed' : ''}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" opacity="${opacity}" data-flow-id="${flowId}"/>`);
    if (flowPoints.length > 0) {
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      parts.push(`<circle cx="${midX}" cy="${midY}" r="6" fill="${color}" stroke="white" stroke-width="1.5" style="pointer-events:none"/><text x="${midX}" y="${midY + 3}" text-anchor="middle" font-size="9" font-weight="600" fill="white" style="pointer-events:none">${flowPoints.length}</text>`);
    }
  });

  // NODES
  Object.entries(nodeLayout).forEach(([nodeId, n]) => {
    const color = COLORS[n.color] || n.color;
    const lightColor = COLORS_LIGHT[n.color] || n.color;
    const nodePoints = (currentData.pointsByNode && currentData.pointsByNode[nodeId]) || [];
    const posCount = nodePoints.filter(p => p.dir === '+').length;
    const negCount = nodePoints.filter(p => p.dir === '-' || p.dir === '−').length;
    const isSel = selected && selected.type === 'node' && selected.id === nodeId;
    const isDimmed = selected && !isSel && !isNodeRelatedToSelection(nodeId);

    if (n.kind === 'convergence') {
      const lines = n.lines || [n.label];
      const lineH = LINE_HEIGHT_CONV;
      const startY = n.y + (n.h - lines.length * lineH) / 2 + lineH * 0.75;
      const textTspans = lines.map((l, i) =>
        `<tspan x="${n.x + n.w / 2}" dy="${i === 0 ? 0 : lineH}">${escapeHtml(l)}</tspan>`
      ).join('');
      parts.push(`<g class="flow-node ${isSel ? 'selected' : ''} ${isDimmed ? 'dimmed' : ''}" data-node-id="${nodeId}">
        <rect class="node-rect" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="${color}" stroke="${color}" stroke-width="1"/>
        <text class="node-label" x="${n.x + n.w / 2}" y="${startY}" fill="white" text-anchor="middle" font-weight="600" style="font-size:12px">${textTspans}</text>
        ${posCount > 0 ? `<g style="pointer-events:none"><circle cx="${n.x + n.w / 2 - 14}" cy="${n.y + n.h - 16}" r="10" fill="#1d9e75" stroke="white" stroke-width="1.5"/><text x="${n.x + n.w / 2 - 14}" y="${n.y + n.h - 13}" text-anchor="middle" font-size="10" font-weight="700" fill="white">+${posCount}</text></g>` : ''}
        ${negCount > 0 ? `<g style="pointer-events:none"><circle cx="${n.x + n.w / 2 + 14}" cy="${n.y + n.h - 16}" r="10" fill="#c44545" stroke="white" stroke-width="1.5"/><text x="${n.x + n.w / 2 + 14}" y="${n.y + n.h - 13}" text-anchor="middle" font-size="10" font-weight="700" fill="white">−${negCount}</text></g>` : ''}
      </g>`);
    } else if (n.kind === 'stage') {
      const lines = n.lines || [n.label];
      const lineH = LINE_HEIGHT_STAGE;
      const startY = n.y + (n.h - lines.length * lineH) / 2 + lineH * 0.8;
      const textTspans = lines.map((l, i) =>
        `<tspan x="${n.x + 6}" dy="${i === 0 ? 0 : lineH}">${escapeHtml(l)}</tspan>`
      ).join('');
      // Badge positioning: place badges at top-right so they don't overlap multi-line text
      parts.push(`<g class="flow-node ${isSel ? 'selected' : ''} ${isDimmed ? 'dimmed' : ''}" data-node-id="${nodeId}">
        <rect class="node-rect" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="4" fill="${lightColor}" stroke="${color}" stroke-width="0.5" opacity="0.6"/>
        <text class="node-label" x="${n.x + 6}" y="${startY}" fill="${color}" style="font-size:10px;font-weight:500">${textTspans}</text>
        ${posCount > 0 ? `<g style="pointer-events:none"><rect x="${n.x + n.w - 32}" y="${n.y + 4}" width="14" height="14" rx="2" fill="#1d9e75"/><text x="${n.x + n.w - 25}" y="${n.y + 14}" text-anchor="middle" font-size="9" font-weight="600" fill="white">+${posCount}</text></g>` : ''}
        ${negCount > 0 ? `<g style="pointer-events:none"><rect x="${n.x + n.w - 16}" y="${n.y + 4}" width="14" height="14" rx="2" fill="#c44545"/><text x="${n.x + n.w - 9}" y="${n.y + 14}" text-anchor="middle" font-size="9" font-weight="600" fill="white">−${negCount}</text></g>` : ''}
      </g>`);
    } else {
      // channel + subchannel
      const lines = n.lines || [n.label];
      const lineH = LINE_HEIGHT_LARGE;
      const startY = n.y + (n.h - lines.length * lineH) / 2 + lineH * 0.8;
      const textTspans = lines.map((l, i) =>
        `<tspan x="${n.x + 8}" dy="${i === 0 ? 0 : lineH}">${escapeHtml(l)}</tspan>`
      ).join('');
      parts.push(`<g class="flow-node ${isSel ? 'selected' : ''} ${isDimmed ? 'dimmed' : ''}" data-node-id="${nodeId}">
        <rect class="node-rect" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="5" fill="${color}" stroke="${color}" stroke-width="1"/>
        <text class="node-label" x="${n.x + 8}" y="${startY}" fill="white" font-weight="500">${textTspans}</text>
        ${posCount > 0 ? `<g style="pointer-events:none"><circle cx="${n.x + n.w - 22}" cy="${n.y + 12}" r="7" fill="#1d9e75" stroke="white" stroke-width="1"/><text x="${n.x + n.w - 22}" y="${n.y + 15}" text-anchor="middle" font-size="9" font-weight="600" fill="white">+${posCount}</text></g>` : ''}
        ${negCount > 0 ? `<g style="pointer-events:none"><circle cx="${n.x + n.w - 8}" cy="${n.y + 12}" r="7" fill="#c44545" stroke="white" stroke-width="1"/><text x="${n.x + n.w - 8}" y="${n.y + 15}" text-anchor="middle" font-size="9" font-weight="600" fill="white">−${negCount}</text></g>` : ''}
      </g>`);
    }
  });

  svg.innerHTML = parts.join('');

  svg.querySelectorAll('[data-node-id]').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      selectNode(el.getAttribute('data-node-id'));
    });
  });
  svg.querySelectorAll('[data-flow-id]').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      selectFlow(el.getAttribute('data-flow-id'));
    });
  });
}

// ====================================================================
// SELECTION
// ====================================================================
function selectNode(id) {
  selected = { type: 'node', id };
  expandedPoint = null;
  addingTo = null;
  renderAll();
}

function selectFlow(id) {
  selected = { type: 'flow', id };
  expandedPoint = null;
  addingTo = null;
  renderAll();
}

function isFlowRelatedToSelection(flowId) {
  if (!selected) return true;
  if (selected.type !== 'node') return false;
  const flow = flowLayout[flowId];
  if (!flow) return false;
  if (flow.from === selected.id || flow.to === selected.id) return true;
  const ch = getChannelRoot(selected.id);
  if (!ch) return false;
  const fromCh = getChannelRoot(flow.from);
  const toCh = getChannelRoot(flow.to);
  return fromCh === ch || toCh === ch;
}

function isNodeRelatedToSelection(nodeId) {
  if (!selected) return true;
  if (selected.type === 'node') {
    if (selected.id === nodeId) return true;
    const ch = getChannelRoot(selected.id);
    const ch2 = getChannelRoot(nodeId);
    return ch && ch === ch2;
  }
  if (selected.type === 'flow') {
    const flow = flowLayout[selected.id];
    if (!flow) return false;
    return flow.from === nodeId || flow.to === nodeId;
  }
  return false;
}

function getChannelRoot(nodeId) {
  if (!nodeId) return null;
  const n = nodeLayout[nodeId];
  if (!n) return null;
  if (n.pathId) return n.pathId;
  return null;
}

// ====================================================================
// PANEL
// ====================================================================
function renderPanel() {
  const panel = document.getElementById('panel');
  if (!selected || !currentData) {
    panel.innerHTML = `<div class="panel-empty">Click any channel, sub-channel, stage, or flow line above to start adding points</div>`;
    return;
  }
  let title, sub, color, points, kind, n;
  if (selected.type === 'node') {
    n = nodeLayout[selected.id];
    if (!n) { panel.innerHTML = `<div class="panel-empty">Node not found</div>`; return; }
    title = n.label;
    sub = nodeSublabel(selected.id, n);
    color = COLORS[n.color] || n.color;
    points = (currentData.pointsByNode && currentData.pointsByNode[selected.id]) || [];
    kind = n.kind;
  } else {
    const flow = flowLayout[selected.id];
    if (!flow) { panel.innerHTML = `<div class="panel-empty">Flow not found</div>`; return; }
    const fromN = nodeLayout[flow.from];
    const toN = nodeLayout[flow.to];
    title = `${fromN ? fromN.label : flow.from} → ${toN ? toN.label : flow.to}`;
    sub = 'Transition / flow line';
    color = COLORS[flow.color] || flow.color;
    points = (currentData.pointsByFlow && currentData.pointsByFlow[selected.id]) || [];
    kind = 'flow';
  }

  const posPoints = points.filter(p => p.dir === '+');
  const negPoints = points.filter(p => p.dir === '-' || p.dir === '−');

  let editControls = '';
  if (isAdminMode) {
    if (kind === 'channel') {
      editControls = `
        <button onclick="renamePath('${n.pathId}')">Rename channel</button>
        <button onclick="editPathStages('${n.pathId}')">Edit stages</button>
        <button onclick="addSubchannel('${n.pathId}')">+ Sub-channel</button>
        <button class="danger" onclick="deletePath('${n.pathId}')">Delete</button>
      `;
    } else if (kind === 'subchannel') {
      editControls = `
        <button onclick="renameSubchannel('${selected.id}')">Rename</button>
        <button class="danger" onclick="deleteSubchannel('${selected.id}')">Delete</button>
      `;
    } else if (kind === 'stage') {
      editControls = `
        <button onclick="renameStageInPath('${n.pathId}', '${n.stageId}')">Rename stage</button>
      `;
    } else if (kind === 'convergence') {
      editControls = `<button onclick="renameConvergence('${selected.id}')">Rename</button>`;
    }
  }

  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title-row">
          <div class="color-dot" style="background:${color}"></div>
          <div>
            <div class="panel-title">${escapeHtml(title)}</div>
            <div class="panel-sub">${escapeHtml(sub)}</div>
          </div>
        </div>
        <div class="panel-edit-controls" style="margin-top:8px${editControls ? '' : ';display:none'}">${editControls}</div>
      </div>
      <div class="panel-stats">
        <div class="stat-block">
          <div class="stat-block-val" style="color:var(--pos)">${posPoints.length}</div>
          <div class="stat-block-lbl">Helping</div>
        </div>
        <div class="stat-block">
          <div class="stat-block-val" style="color:var(--neg)">${negPoints.length}</div>
          <div class="stat-block-lbl">Hurting</div>
        </div>
      </div>
    </div>

    <div class="plusminus-grid">
      <div class="pm-column pos">
        <div class="pm-header">
          <div class="pm-header-title pos">+ What's helping</div>
          <div class="pm-header-count">${posPoints.length}</div>
        </div>
        ${renderAddOrButton('+')}
        ${posPoints.length === 0 && (!addingTo || addingTo.dir !== '+') ? '<div style="font-size:11px;color:var(--ink-mute);padding:6px 0;text-align:center;font-style:italic">Nothing here yet</div>' : ''}
        ${posPoints.map(p => renderPoint(p)).join('')}
      </div>
      <div class="pm-column neg">
        <div class="pm-header">
          <div class="pm-header-title neg">− What's hurting</div>
          <div class="pm-header-count">${negPoints.length}</div>
        </div>
        ${renderAddOrButton('-')}
        ${negPoints.length === 0 && (!addingTo || addingTo.dir !== '-') ? '<div style="font-size:11px;color:var(--ink-mute);padding:6px 0;text-align:center;font-style:italic">Nothing here yet</div>' : ''}
        ${negPoints.map(p => renderPoint(p)).join('')}
      </div>
    </div>
  `;
  attachPanelListeners();
}

function nodeSublabel(nodeId, n) {
  if (n.kind === 'channel') return 'Channel · top-level group';
  if (n.kind === 'subchannel') return `Sub-channel · part of ${pathNameById(n.pathId)}`;
  if (n.kind === 'stage') return `Stage · ${pathNameById(n.pathId)} → ${subchannelNameById(n.parent)}`;
  if (n.kind === 'convergence') return 'Convergence point (shared by all channels)';
  return '';
}

function pathNameById(id) {
  const p = currentData.paths.find(p => p.id === id);
  return p ? p.name : id;
}

function subchannelNameById(id) {
  for (const p of currentData.paths) {
    const s = p.subchannels.find(s => s.id === id);
    if (s) return s.name;
  }
  return id;
}

function renderAddOrButton(dir) {
  if (addingTo && addingTo.dir === dir && isAddTargetMatch()) {
    return renderAddForm(dir);
  }
  return `<button class="add-point-btn" data-add="${dir}">+ Add ${dir === '+' ? 'helping' : 'hurting'} point</button>`;
}

function isAddTargetMatch() {
  if (!addingTo || !selected) return false;
  return addingTo.type === selected.type && addingTo.id === selected.id;
}

function renderAddForm(dir) {
  return `
    <div class="add-form">
      <div class="form-row full">
        <div class="form-field">
          <label class="form-label">Point title</label>
          <input class="form-input" id="add-title" placeholder="${dir === '+' ? 'e.g. Switched IG to 10-sec reels' : 'e.g. Lost top broker'}" autofocus>
        </div>
      </div>
      <div class="form-row">
        <div class="form-field">
          <label class="form-label">Owner</label>
          <select class="form-select" id="add-owner">
            ${getTeamMembers().map(m => `<option>${escapeHtml(m)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Status</label>
          <select class="form-select" id="add-status">
            <option value="proposed">Proposed</option>
            <option value="running">Running</option>
            <option value="scaleup">Scale up</option>
            <option value="kill">Kill</option>
          </select>
        </div>
      </div>
      <div class="form-row full">
        <div class="form-field">
          <label class="form-label">Hypothesis (why you think it ${dir === '+' ? 'helps' : 'hurts'})</label>
          <textarea class="form-textarea" id="add-hypothesis" placeholder="Optional"></textarea>
        </div>
      </div>
      <div class="form-row full">
        <div class="form-field">
          <label class="form-label">Evidence / data</label>
          <textarea class="form-textarea" id="add-evidence" placeholder="Optional — before/after numbers, links"></textarea>
        </div>
      </div>
      <div class="form-actions">
        <button onclick="cancelAdd()">Cancel</button>
        <button class="primary" onclick="saveNewPoint('${dir}')">Add</button>
      </div>
    </div>
  `;
}

function renderPoint(p) {
  const isExpanded = expandedPoint === p.id;
  const st = normalizeStatus(p.status);
  return `
    <div class="point-card ${isExpanded ? 'expanded' : ''}" data-point-id="${p.id}">
      <div class="point-title">${escapeHtml(p.title)}</div>
      <div class="point-meta">
        <span class="point-owner">${escapeHtml(p.owner)}</span>
        <span class="point-status ${st}">${escapeHtml(statusLabel(st))}</span>
        ${p.created ? `<span>added ${escapeHtml(p.created)}</span>` : ''}
      </div>
      <div class="point-detail">
        ${p.hypothesis ? `<div class="point-detail-row"><strong>Hypothesis:</strong> ${escapeHtml(p.hypothesis)}</div>` : '<div class="point-detail-row" style="color:var(--ink-mute);font-style:italic">No hypothesis yet</div>'}
        ${p.evidence ? `<div class="point-detail-row"><strong>Evidence:</strong> ${escapeHtml(p.evidence)}</div>` : '<div class="point-detail-row" style="color:var(--ink-mute);font-style:italic">No evidence yet</div>'}
        <div class="point-detail-row" style="color:var(--ink-mute);font-size:10px;margin-top:6px">
          Added ${escapeHtml(p.created || '—')}${p.author ? ' by ' + escapeHtml(p.author) : ''}${p.last_edited ? ` · last edited ${escapeHtml(p.last_edited)}${p.last_editor ? ' by ' + escapeHtml(p.last_editor) : ''}` : ''}
        </div>
        <div class="point-actions">
          <button data-edit-point="${p.id}">Edit</button>
          <button class="danger" data-delete-point="${p.id}">Delete</button>
        </div>
      </div>
    </div>
  `;
}

function attachPanelListeners() {
  document.querySelectorAll('[data-point-id]').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('[data-edit-point]') || e.target.closest('[data-delete-point]')) return;
      const id = el.dataset.pointId;
      expandedPoint = expandedPoint === id ? null : id;
      renderPanel();
    });
  });
  document.querySelectorAll('[data-edit-point]').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      editPoint(el.dataset.editPoint);
    });
  });
  document.querySelectorAll('[data-delete-point]').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      deletePoint(el.dataset.deletePoint);
    });
  });
  document.querySelectorAll('[data-add]').forEach(el => {
    el.addEventListener('click', () => {
      const dir = el.dataset.add;
      addingTo = { type: selected.type, id: selected.id, dir };
      renderPanel();
      setTimeout(() => {
        const t = document.getElementById('add-title');
        if (t) t.focus();
      }, 50);
    });
  });
}

// ====================================================================
// POINT ACTIONS
// ====================================================================
function saveNewPoint(dir) {
  const title = document.getElementById('add-title').value.trim();
  if (!title) { toast('Title required', true); return; }
  const point = {
    id: 'pt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
    title, dir,
    owner: document.getElementById('add-owner').value,
    status: document.getElementById('add-status').value,
    hypothesis: document.getElementById('add-hypothesis').value.trim(),
    evidence: document.getElementById('add-evidence').value.trim(),
    created: todayStr(),
    author: editorName || 'unknown',
    last_edited: '',
    last_editor: '',
  };
  if (selected.type === 'node') {
    if (!currentData.pointsByNode) currentData.pointsByNode = {};
    if (!currentData.pointsByNode[selected.id]) currentData.pointsByNode[selected.id] = [];
    currentData.pointsByNode[selected.id].push(point);
  } else {
    if (!currentData.pointsByFlow) currentData.pointsByFlow = {};
    if (!currentData.pointsByFlow[selected.id]) currentData.pointsByFlow[selected.id] = [];
    currentData.pointsByFlow[selected.id].push(point);
  }
  addingTo = null;
  markDirty();
  renderAll();
}

function cancelAdd() {
  addingTo = null;
  renderPanel();
}

function findPoint(id) {
  for (const arr of Object.values(currentData.pointsByNode || {})) {
    const p = arr.find(p => p.id === id);
    if (p) return p;
  }
  for (const arr of Object.values(currentData.pointsByFlow || {})) {
    const p = arr.find(p => p.id === id);
    if (p) return p;
  }
  return null;
}

function editPoint(id) {
  const p = findPoint(id);
  if (!p) return;
  const newTitle = prompt('Title:', p.title);
  if (newTitle === null) return;
  if (newTitle.trim()) p.title = newTitle.trim();
  const newHyp = prompt('Hypothesis (leave blank to keep):', p.hypothesis || '');
  if (newHyp !== null) p.hypothesis = newHyp.trim();
  const newEv = prompt('Evidence / data (leave blank to keep):', p.evidence || '');
  if (newEv !== null) p.evidence = newEv.trim();
  const newOwner = prompt('Owner (leave blank to keep):', p.owner || '');
  if (newOwner !== null && newOwner.trim()) p.owner = newOwner.trim();
  const newStatus = prompt('Status (proposed / running / scaleup / kill):', normalizeStatus(p.status));
  if (newStatus && ['proposed', 'running', 'scaleup', 'kill'].includes(newStatus.trim().toLowerCase())) {
    p.status = newStatus.trim().toLowerCase();
  }
  p.last_edited = todayStr();
  p.last_editor = editorName || 'unknown';
  markDirty();
  renderAll();
}

function deletePoint(id) {
  if (!confirm('Delete this point?')) return;
  for (const arr of Object.values(currentData.pointsByNode || {})) {
    const idx = arr.findIndex(p => p.id === id);
    if (idx !== -1) { arr.splice(idx, 1); markDirty(); renderAll(); return; }
  }
  for (const arr of Object.values(currentData.pointsByFlow || {})) {
    const idx = arr.findIndex(p => p.id === id);
    if (idx !== -1) { arr.splice(idx, 1); markDirty(); renderAll(); return; }
  }
}

// ====================================================================
// STRUCTURAL EDITS
// ====================================================================
function newId(prefix) {
  return prefix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
}

function addNewPath() {
  if (!isAdminMode) { toast('Admin only', true); return; }
  showModal(`
    <div class="modal-head">
      <h2>Add new channel / path</h2>
      <button class="modal-close" onclick="closeModal()">×</button>
    </div>
    <div style="font-size:12px;color:var(--ink-soft);margin-bottom:14px;line-height:1.5">
      A new top-level channel with its own sub-channels and stage sequence. Use this for a whole new product (like "Farmer loans") or a whole new acquisition path (like "Affiliate" or "Events").
    </div>
    <div class="form-row full">
      <div class="form-field">
        <label class="form-label">Channel name</label>
        <input class="form-input" id="newpath-name" placeholder="e.g. Farmer loans" autofocus>
      </div>
    </div>
    <div class="form-row">
      <div class="form-field">
        <label class="form-label">Lane</label>
        <select class="form-select" id="newpath-lane">
          <option value="marketing">Marketing</option>
          <option value="sales">Sales</option>
          <option value="other">Other</option>
        </select>
      </div>
      <div class="form-field">
        <label class="form-label">Color</label>
        <select class="form-select" id="newpath-color">
          <option value="mk">Green (Marketing)</option>
          <option value="sl">Orange (Sales)</option>
          <option value="rk">Burgundy (Risk)</option>
          <option value="out">Grey (Other)</option>
        </select>
      </div>
    </div>
    <div class="form-row full">
      <div class="form-field">
        <label class="form-label">Stages (comma-separated, ending at form 1F)</label>
        <input class="form-input" id="newpath-stages" value="Impression, Click, Form filled (1F)">
      </div>
    </div>
    <div class="form-row full">
      <div class="form-field">
        <label class="form-label">Sub-channels (comma-separated, one or more)</label>
        <input class="form-input" id="newpath-subs" value="Default sub-channel">
      </div>
    </div>
    <div class="form-actions">
      <button onclick="closeModal()">Cancel</button>
      <button class="primary" onclick="commitNewPath()">Create channel</button>
    </div>
  `);
}

function commitNewPath() {
  const name = document.getElementById('newpath-name').value.trim();
  if (!name) { toast('Name required', true); return; }
  const lane = document.getElementById('newpath-lane').value;
  const color = document.getElementById('newpath-color').value;
  const stages = document.getElementById('newpath-stages').value.split(',').map(s => s.trim()).filter(s => s).map(s => ({ id: newId('st'), name: s }));
  if (stages.length === 0) { toast('At least one stage required', true); return; }
  const subs = document.getElementById('newpath-subs').value.split(',').map(s => s.trim()).filter(s => s).map(s => ({ id: newId('sub'), name: s }));
  if (subs.length === 0) { toast('At least one sub-channel required', true); return; }
  currentData.paths.push({
    id: newId('path'),
    name, color, lane,
    subchannels: subs,
    stages,
  });
  markDirty();
  closeModal();
  renderAll();
  toast('Channel added. Save to commit.');
}

function renamePath(pathId) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  const p = currentData.paths.find(p => p.id === pathId);
  if (!p) return;
  const n = prompt('Channel name:', p.name);
  if (n === null) return;
  if (n.trim()) { p.name = n.trim(); markDirty(); renderAll(); }
}

function deletePath(pathId) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  const p = currentData.paths.find(p => p.id === pathId);
  if (!p) return;
  if (!confirm(`Delete channel "${p.name}" and all its sub-channels, stages, and points?`)) return;
  // Remove all related node points
  const idsToRemove = [p.id];
  p.subchannels.forEach(sub => {
    idsToRemove.push(sub.id);
    p.stages.forEach(st => idsToRemove.push(`${sub.id}__${st.id}`));
  });
  idsToRemove.forEach(id => {
    if (currentData.pointsByNode) delete currentData.pointsByNode[id];
  });
  // Remove flows
  if (currentData.pointsByFlow) {
    Object.keys(currentData.pointsByFlow).forEach(flowId => {
      if (idsToRemove.some(id => flowId.includes(id))) delete currentData.pointsByFlow[flowId];
    });
  }
  currentData.paths = currentData.paths.filter(x => x.id !== pathId);
  selected = null;
  markDirty();
  renderAll();
}

function addSubchannel(pathId) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  const p = currentData.paths.find(p => p.id === pathId);
  if (!p) return;
  const name = prompt('New sub-channel name:');
  if (!name || !name.trim()) return;
  p.subchannels.push({ id: newId('sub'), name: name.trim() });
  markDirty();
  renderAll();
}

function renameSubchannel(subId) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  for (const p of currentData.paths) {
    const s = p.subchannels.find(s => s.id === subId);
    if (s) {
      const n = prompt('Sub-channel name:', s.name);
      if (n === null) return;
      if (n.trim()) { s.name = n.trim(); markDirty(); renderAll(); }
      return;
    }
  }
}

function deleteSubchannel(subId) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  for (const p of currentData.paths) {
    const idx = p.subchannels.findIndex(s => s.id === subId);
    if (idx !== -1) {
      if (p.subchannels.length === 1) { toast('Cannot delete the only sub-channel — delete the channel instead', true); return; }
      if (!confirm(`Delete sub-channel "${p.subchannels[idx].name}"?`)) return;
      const removedSub = p.subchannels[idx];
      if (currentData.pointsByNode) {
        delete currentData.pointsByNode[subId];
        p.stages.forEach(st => delete currentData.pointsByNode[`${subId}__${st.id}`]);
      }
      p.subchannels.splice(idx, 1);
      selected = null;
      markDirty();
      renderAll();
      return;
    }
  }
}

function editPathStages(pathId) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  const p = currentData.paths.find(p => p.id === pathId);
  if (!p) return;
  const current = p.stages.map(s => s.name).join(', ');
  const input = prompt(`Edit stage names for "${p.name}" (comma-separated). Existing stages with renamed entries keep their points; new entries are added.`, current);
  if (input === null) return;
  const newNames = input.split(',').map(s => s.trim()).filter(s => s);
  if (newNames.length === 0) { toast('Need at least one stage', true); return; }
  // Map: preserve as many existing IDs as possible by position
  const newStages = newNames.map((name, i) => {
    if (p.stages[i]) {
      return { id: p.stages[i].id, name };
    }
    return { id: newId('st'), name };
  });
  // For stages being removed (where newStages.length < p.stages.length), clean up points
  if (newStages.length < p.stages.length && currentData.pointsByNode) {
    const removedStages = p.stages.slice(newStages.length);
    p.subchannels.forEach(sub => {
      removedStages.forEach(rs => delete currentData.pointsByNode[`${sub.id}__${rs.id}`]);
    });
  }
  p.stages = newStages;
  markDirty();
  renderAll();
}

function renameStageInPath(pathId, stageId) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  const p = currentData.paths.find(p => p.id === pathId);
  if (!p) return;
  const st = p.stages.find(s => s.id === stageId);
  if (!st) return;
  const n = prompt('Stage name:', st.name);
  if (n === null) return;
  if (n.trim()) { st.name = n.trim(); markDirty(); renderAll(); }
}

function renameConvergence(id) {
  if (!isAdminMode) { toast('Admin only', true); return; }
  const c = currentData.convergence.find(c => c.id === id);
  if (!c) return;
  const n = prompt('Name:', c.name);
  if (n === null) return;
  if (n.trim()) { c.name = n.trim(); markDirty(); renderAll(); }
}

// ====================================================================
// SUMMARY TABLE
// ====================================================================
function renderSummary() {
  const wrap = document.getElementById('summary');
  if (!currentData) { wrap.innerHTML = ''; return; }
  let totalPos = 0, totalNeg = 0, byStatus = { proposed: 0, running: 0, scaleup: 0, kill: 0 }, byOwner = {};
  const all = [];
  for (const arr of Object.values(currentData.pointsByNode || {})) all.push(...arr);
  for (const arr of Object.values(currentData.pointsByFlow || {})) all.push(...arr);
  all.forEach(p => {
    if (p.dir === '+') totalPos++; else totalNeg++;
    const st = normalizeStatus(p.status);
    byStatus[st] = (byStatus[st] || 0) + 1;
    byOwner[p.owner] = (byOwner[p.owner] || 0) + 1;
  });
  const topOwners = Object.entries(byOwner).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([o, n]) => `${o} (${n})`).join(', ') || '—';
  wrap.innerHTML = `
    <div class="summary-head">Funnel summary</div>
    <div class="summary-grid">
      <div class="summary-card">
        <div class="summary-card-lbl">Total points</div>
        <div class="summary-card-val">${all.length}</div>
      </div>
      <div class="summary-card">
        <div class="summary-card-lbl">+ Helping / − Hurting</div>
        <div class="summary-card-val"><span class="pos">${totalPos}</span> / <span class="neg">${totalNeg}</span></div>
      </div>
      <div class="summary-card">
        <div class="summary-card-lbl">Status spread</div>
        <div class="summary-card-val" style="font-size:13px;font-weight:500">${byStatus.proposed} Proposed · ${byStatus.running} Running · ${byStatus.scaleup} Scale up · ${byStatus.kill} Kill</div>
      </div>
      <div class="summary-card">
        <div class="summary-card-lbl">Most active owners</div>
        <div class="summary-card-val" style="font-size:13px;font-weight:500">${escapeHtml(topOwners)}</div>
      </div>
    </div>
  `;
}

// ====================================================================
// PER-PERSON SUMMARY
// ====================================================================
let personFilter = '';

// Build a breadcrumb describing where a point lives in the funnel
function nodeBreadcrumb(nodeId) {
  // Channel?
  const p = currentData.paths.find(p => p.id === nodeId);
  if (p) return p.name;
  // Subchannel?
  for (const path of currentData.paths) {
    const sub = path.subchannels.find(s => s.id === nodeId);
    if (sub) return `${path.name} › ${sub.name}`;
    // Stage (format: subId__stageId)
    for (const sub2 of path.subchannels) {
      for (const st of path.stages) {
        if (nodeId === `${sub2.id}__${st.id}`) {
          return `${path.name} › ${sub2.name} › ${st.name}`;
        }
      }
    }
  }
  // Convergence?
  const conv = currentData.convergence.find(c => c.id === nodeId);
  if (conv) return conv.name;
  return nodeId;
}

function flowBreadcrumb(flowId) {
  // flowId = fromId__to__toId
  const parts = flowId.split('__to__');
  if (parts.length === 2) {
    return `${nodeBreadcrumb(parts[0])} → ${nodeBreadcrumb(parts[1])}`;
  }
  return flowId;
}

// Collect all points by a given owner, with location
function pointsByOwner(owner) {
  const result = [];
  for (const [nodeId, arr] of Object.entries(currentData.pointsByNode || {})) {
    arr.forEach(p => {
      if (p.owner === owner) result.push({ ...p, location: nodeBreadcrumb(nodeId), locType: 'node' });
    });
  }
  for (const [flowId, arr] of Object.entries(currentData.pointsByFlow || {})) {
    arr.forEach(p => {
      if (p.owner === owner) result.push({ ...p, location: flowBreadcrumb(flowId), locType: 'flow' });
    });
  }
  return result;
}

function renderPersonSummary() {
  const wrap = document.getElementById('person-summary');
  if (!wrap || !currentData) return;

  const team = getTeamMembers();
  // Default to first person if none selected
  if (!personFilter && team.length > 0) personFilter = team[0];

  const pts = pointsByOwner(personFilter);
  const pos = pts.filter(p => p.dir === '+');
  const neg = pts.filter(p => p.dir === '-' || p.dir === '−');

  // Status counts for this person
  const sc = { proposed: 0, running: 0, scaleup: 0, kill: 0 };
  pts.forEach(p => { sc[normalizeStatus(p.status)]++; });

  function itemHtml(p) {
    const st = normalizeStatus(p.status);
    return `
      <div class="person-item">
        <div class="person-item-title">${escapeHtml(p.title)}</div>
        <div class="person-item-loc">📍 ${escapeHtml(p.location)}</div>
        <div class="person-item-meta">
          <span class="point-status ${st}">${escapeHtml(statusLabel(st))}</span>
          ${p.created ? `<span>added ${escapeHtml(p.created)}</span>` : ''}
          ${p.last_edited ? `<span>· edited ${escapeHtml(p.last_edited)}</span>` : ''}
        </div>
      </div>
    `;
  }

  wrap.innerHTML = `
    <div class="person-summary-head">
      <h3>By person</h3>
      <select class="person-select" id="person-select">
        ${team.map(m => `<option value="${escapeHtml(m)}" ${m === personFilter ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
      </select>
    </div>
    <div class="person-stat-line">
      <strong>${escapeHtml(personFilter)}</strong> owns ${pts.length} point${pts.length === 1 ? '' : 's'} —
      ${pos.length} helping, ${neg.length} hurting ·
      ${sc.proposed} proposed, ${sc.running} running, ${sc.scaleup} scale up, ${sc.kill} kill
    </div>
    <div class="person-cols">
      <div class="person-col pos">
        <div class="person-col-head pos"><span>+ Helping</span><span>${pos.length}</span></div>
        ${pos.length === 0 ? '<div class="person-empty">No helping points</div>' : pos.map(itemHtml).join('')}
      </div>
      <div class="person-col neg">
        <div class="person-col-head neg"><span>− Hurting</span><span>${neg.length}</span></div>
        ${neg.length === 0 ? '<div class="person-empty">No hurting points</div>' : neg.map(itemHtml).join('')}
      </div>
    </div>
  `;

  const sel = document.getElementById('person-select');
  if (sel) {
    sel.addEventListener('change', () => {
      personFilter = sel.value;
      renderPersonSummary();
    });
  }
}

// ====================================================================
// MODAL
// ====================================================================
function showModal(content) {
  closeModal();
  const div = document.createElement('div');
  div.className = 'modal-bg';
  div.id = 'modal-bg';
  div.innerHTML = `<div class="modal" onclick="event.stopPropagation()">${content}</div>`;
  div.addEventListener('click', () => closeModal());
  document.body.appendChild(div);
}

function closeModal() {
  const m = document.getElementById('modal-bg');
  if (m) m.remove();
}

// ====================================================================
// UTILS
// ====================================================================
function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function toast(msg, isError) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isError ? ' error-toast' : '');
  setTimeout(() => { t.className = 'toast'; }, 2500);
}

// ====================================================================
// MAIN
// ====================================================================
function renderAll() {
  renderSankey();
  renderPanel();
  renderSummary();
  renderPersonSummary();
  document.getElementById('editor-name-display').textContent = editorName || '—';
}

document.addEventListener('click', e => {
  if (e.target.id === 'sankey-wrap' || e.target.id === 'sankey') {
    selected = null;
    expandedPoint = null;
    addingTo = null;
    renderAll();
  }
});


// ====================================================================
// BOOTSTRAP — build HTML into the root container
// ====================================================================
(function bootstrap() {
  const root = document.getElementById('pavenow-funnel-root');
  if (!root) {
    console.error('pavenow-funnel-root container not found');
    return;
  }
  root.innerHTML = `<div class="app" id="app-root">

<div class="head">
  <div>
    <h1>PaveNow funnel — by channel</h1>
    <div class="sub">Click any node or flow to add what's helping (+) or hurting (−). Save to commit your changes to GitHub.</div>
  </div>
  <div class="head-actions">
    <span class="admin-badge admin-only">🔓 Admin mode</span>
    <button onclick="toggleAdmin()" id="admin-toggle-btn">Admin</button>
    <button onclick="openConfig()">⚙ Config</button>
    <button onclick="loadFromGitHub()">↻ Refresh</button>
    <button onclick="openVersionHistory()">⏱ History</button>
    <button class="primary" onclick="openSaveDialog()" id="save-btn">Save to GitHub</button>
  </div>
</div>

<div id="setup-banner-wrap"></div>

<div class="sync-bar">
  <div class="dot" id="sync-dot"></div>
  <div class="info" id="sync-status">Loading…</div>
  <div class="spacer"></div>
  <div class="info">Editing as <span class="editor-name" id="editor-name-display">—</span> <button onclick="setEditorName()" style="padding:2px 8px;font-size:10px;margin-left:6px">change</button></div>
</div>

<div class="legend">
  <div class="legend-item"><div class="legend-swatch" style="background:#2d8a6f"></div>Marketing</div>
  <div class="legend-item"><div class="legend-swatch" style="background:#b56930"></div>Sales</div>
  <div class="legend-item"><div class="legend-swatch" style="background:#8a3950"></div>Risk</div>
  <div class="legend-item"><div class="legend-swatch" style="background:#555"></div>Outcome</div>
</div>

<div id="sankey-wrap">
  <svg id="sankey" viewBox="0 0 1700 1000" xmlns="http://www.w3.org/2000/svg"></svg>
  <p class="hint">Click a node to edit its name or stages. Click flow lines for transition-level points.</p>
</div>

<div id="summary" class="summary-table"></div>

<div id="person-summary" class="person-summary"></div>

<div class="panel" id="panel">
  <div class="panel-empty">Click any channel, sub-channel, stage, or flow line above to start adding points</div>
</div>

<div class="head-actions add-new-path-wrap" style="margin-top: 12px; justify-content: center;">
  <button onclick="addNewPath()">+ Add new channel / path</button>
  <button onclick="openTeamManager()">👥 Manage team</button>
  <button onclick="changeAdminPassword()">🔑 Change admin password</button>
  <button onclick="hardRefreshCDN()" title="Force jsDelivr to purge the cached app.js/app.css so updates are visible immediately">⚡ Force code update</button>
</div>

</div>

<div class="toast" id="toast"></div>

<div id="modal-wrap"></div>`;
})();

loadConfig();
renderSetupBanner();
document.getElementById('editor-name-display').textContent = editorName || '—';
loadFromGitHub();