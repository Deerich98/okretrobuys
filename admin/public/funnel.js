// The former FlipPress Leads section, presented as a dedicated OKRB admin page.
window.okrbFunnel = ({ api, h, money, int, dt, stat }) => {
  const root = document.querySelector('#tab-funnel');
  const states = ['started', 'awaiting_photos', 'awaiting_price', 'negotiating', 'secured', 'scheduled', 'completed', 'throwaway', 'ghosted'];
  const rungs = ['Shadow', 'Suggest', 'Auto-safe', 'Full'];
  const label = s => s.replace(/_/g, ' ');
  let data, filter = 'all', search = '', seq = 0;
  const button = (text, click, attrs = {}) => h('button', { type: 'button', class: 'btn btn-ghost', text, onclick: click, ...attrs });
  const card = (title, ...kids) => h('div', { class: 'section card' }, h('h3', { text: title }), ...kids);
  const note = h('p', { role: 'status', 'aria-live': 'polite' });
  async function save(payload, source, done) {
    source.disabled = true;
    note.textContent = 'Saving…';
    try {
      await api('funnel', { method: 'POST', body: JSON.stringify(payload) });
      done?.();
      await load();
      note.textContent = 'Saved.';
    } catch (e) { if (data) paint(); note.textContent = `Could not save: ${e.message}`; }
    finally { source.disabled = false; }
  }
  function rungSelect(value, onChange, name, isLead = false) {
    const select = h('select', { 'aria-label': name, onchange: e => onChange(Number(e.target.value), select) },
      rungs.map((text, i) => h('option', { value: i, text: isLead && i === 0 ? 'Default (global rung)' : `${i} · ${text}` })));
    select.value = String(value ?? 0);
    return select;
  }
  function starDialog(lead) {
    const dialog = h('dialog', { class: 'card funnel-dialog', 'aria-labelledby': 'funnel-deal-title' });
    const select = h('select', { 'aria-label': 'Bundle bucket' }, h('option', { value: '', text: 'Star without linking' }),
      data.buckets.map(b => h('option', { value: b.id, text: `${b.name} · ${money(b.buy_cost)} · ${dt(b.created_at)}` })));
    select.value = lead.linked_bundle_bucket_id || '';
    const find = h('input', { placeholder: 'Search bundle buckets…', 'aria-label': 'Search bundle buckets', oninput: e => {
      const words = e.target.value.trim().toLowerCase().split(/\s+/);
      [...select.options].forEach(o => { o.hidden = !!o.value && !words.every(w => o.textContent.toLowerCase().includes(w)); });
    } });
    const close = () => { dialog.close(); dialog.remove(); };
    dialog.addEventListener('cancel', e => { if (dialog.dataset.saving) e.preventDefault(); });
    dialog.addEventListener('close', () => dialog.remove());
    const error = h('p', { class: 'error', role: 'alert' });
    const controls = h('fieldset', {}, find, select);
    async function submit(converted) {
      controls.disabled = true;
      dialog.dataset.saving = 'true';
      try {
        await api('funnel', { method: 'POST', body: JSON.stringify({ action: 'star', psid: lead.psid, converted, bucket_id: select.value || null }) });
        close(); await load(); note.textContent = converted ? 'Deal saved.' : 'Deal unstarred.';
      } catch (e) { error.textContent = `Could not save: ${e.message}`; }
      finally { controls.disabled = false; delete dialog.dataset.saving; }
    }
    controls.append(h('div', { class: 'row' },
      lead.is_converted ? button('Unstar', () => submit(false)) : null,
      button('Cancel', close), button('Save deal', () => submit(true), { class: 'btn btn-red' })));
    dialog.append(h('h3', { id: 'funnel-deal-title', text: `Mark as a deal · ${lead.name || 'Unknown'}` }),
      h('p', { class: 'muted', text: 'Link the haul’s bundle bucket to feed ad ROI, or star without linking.' }), controls, error);
    document.body.append(dialog); dialog.showModal();
  }
  function leadRow(lead, withDraft = true) {
    const star = button(lead.is_converted ? '★' : '☆', () => starDialog(lead), { 'aria-label': `Edit deal for ${lead.name || 'Unknown'}`, 'aria-pressed': String(!!lead.is_converted) });
    const row = h('div', { class: 'funnel-lead' }, h('div', { class: 'row' }, star,
      h('div', { class: 'funnel-name' }, h('strong', { text: lead.name || 'Unknown' }),
        h('div', { class: 'muted', text: `${label(lead.funnel_state)}${lead.is_repeat ? ' · repeat' : ''}` })),
      rungSelect(lead.auto_rung, (auto_rung, el) => save({ action: 'rung', psid: lead.psid, auto_rung }, el), `Autonomy for ${lead.name || 'Unknown'}`, true),
      h('span', { class: 'muted', text: `${int(lead.message_count)} messages · ${dt(lead.last_message_at)}` })));
    const draft = data.drafts.find(d => d.psid === lead.psid);
    if (withDraft && draft) row.append(h('details', {}, h('summary', { text: `Latest draft · ${draft.mode} · ${draft.status} · ${dt(draft.created_at)}` }),
      h('p', { class: 'muted', text: [draft.shortcut_code, draft.gate ? `Gate ${draft.gate}` : null, draft.funnel_state_at].filter(Boolean).join(' · ') }),
      h('p', { text: draft.text || '(No text)' })));
    return row;
  }
  function paint() {
    const { leads, ads, settings } = data;
    const counts = Object.fromEntries(states.map(s => [s, leads.filter(l => l.funnel_state === s).length]));
    const spend = ads.reduce((n, a) => n + Number(a.spend || 0), 0);
    const conv = ads.reduce((n, a) => n + Number(a.messages_started || 0), 0);
    const byAd = new Map();
    for (const a of ads) {
      const roll = byAd.get(a.ad_id) || { name: a.ad_name || a.ad_id, spend: 0, conv: 0 };
      roll.spend += Number(a.spend || 0); roll.conv += Number(a.messages_started || 0); byAd.set(a.ad_id, roll);
    }
    const followUp = leads.filter(l => ['awaiting_photos', 'awaiting_price', 'negotiating', 'scheduled'].includes(l.funnel_state) && l.last_inbound_at && Date.parse(l.last_inbound_at) < Date.now() - 86400000)
      .sort((a, b) => Date.parse(a.last_inbound_at) - Date.parse(b.last_inbound_at));
    const live = settings && !settings.kill_switch && settings.global_rung >= 2;
    const toggle = h('input', { type: 'checkbox', id: 'funnel-live', disabled: !settings, onchange: e => save({ action: 'settings', kill_switch: !e.target.checked }, toggle) });
    toggle.checked = !!settings && !settings.kill_switch;
    const control = card(`Auto-Responder · ${settings ? live ? 'LIVE' : 'SHADOW' : 'Unavailable'}`,
      h('p', { class: 'muted', text: 'Sends only at rung 2+ with live sending on. 0 Shadow · 1 Suggest · 2 Auto-safe · 3 Full.' }),
      settings ? h('div', { class: 'row' }, h('label', { for: 'funnel-live' }, toggle, ' Live sending'),
        rungSelect(settings.global_rung, (global_rung, el) => save({ action: 'settings', global_rung }, el), 'Global autonomy rung'),
        h('span', { class: 'muted', text: `Daily send cap: ${int(settings.daily_send_cap)}` })) : h('p', { class: 'error', text: 'Settings are unavailable.' }));
    const list = h('div');
    const select = h('select', { 'aria-label': 'Filter funnel state', onchange: e => { filter = e.target.value; paintList(); } },
      h('option', { value: 'all', text: 'All states' }), states.map(s => h('option', { value: s, text: `${label(s)} (${counts[s]})` })));
    select.value = filter;
    const input = h('input', { value: search, placeholder: 'Search name…', 'aria-label': 'Search funnel leads', oninput: e => { search = e.target.value; paintList(); } });
    function paintList() {
      const words = search.trim().toLowerCase().split(/\s+/);
      const matches = leads.filter(l => (filter === 'all' || l.funnel_state === filter) && words.every(w => (l.name || '').toLowerCase().includes(w)));
      list.replaceChildren(...matches.slice(0, 200).map(l => leadRow(l)), h('p', { class: 'muted', text: matches.length ? `Showing ${Math.min(matches.length, 200)} of ${matches.length}. Filter or search to narrow down.` : 'No leads match.' }));
    }
    const board = card('Conversion Funnel', h('div', { class: 'grid' }, states.map(s => button(`${label(s)} · ${counts[s]}`, e => {
      filter = filter === s ? 'all' : s; select.value = filter; paintList();
      board.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === e.currentTarget && filter !== 'all')));
    }, { 'aria-pressed': String(filter === s) }))));
    const perAd = [...byAd.values()].sort((a, b) => b.spend - a.spend);
    root.replaceChildren(h('a', { class: 'btn btn-ghost', href: '#insights', text: '← Back to Insights' }), note,
      h('p', { class: 'muted', text: 'All leads (latest 2,000) · ad performance over the last 30 days.' }), control,
      h('div', { class: 'grid' }, stat('Leads', int(leads.length), 'Messenger', `${leads.filter(l => l.is_repeat).length} repeat`),
        stat('Conversions', int(leads.filter(l => l.is_converted).length), 'Starred deals'), stat('Ad spend · 30d', money(spend), 'Meta ads', `${int(conv)} conversations`),
        stat('Cost / conversation', conv ? money(spend / conv) : '—', 'Last 30 days')),
      board, card('Which Ads Win · last 30 days', perAd.length ? h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Ad', 'Spend', 'Conversations', 'Cost / conversation'].map(text => h('th', { text })))),
        h('tbody', {}, perAd.map(a => h('tr', {}, [a.name, money(a.spend), int(a.conv), a.conv ? money(a.spend / a.conv) : '—'].map(text => h('td', { text }))))))) : h('p', { class: 'muted', text: 'No ad spend in the last 30 days.' })),
      card(`Follow-Up Queue · ${followUp.length}`, h('p', { class: 'muted', text: 'Mid-funnel leads whose last inbound reply is over 24 hours old.' }),
        followUp.length ? followUp.slice(0, 50).map(l => h('div', {}, leadRow(l, false), h('p', { class: 'muted', text: `${Math.floor((Date.now() - Date.parse(l.last_inbound_at)) / 86400000)} days waiting` }))) : h('p', { text: 'Nothing waiting on a nudge.' }),
        followUp.length > 50 ? h('p', { class: 'muted', text: `+${followUp.length - 50} more waiting` }) : null),
      card('Leads', h('div', { class: 'row' }, select, input), list));
    paintList();
  }
  async function load() {
    const current = ++seq;
    if (!data) root.replaceChildren(h('p', { class: 'muted', text: 'Loading leads and funnel…' }));
    try { const next = await api('funnel'); if (seq === current) { data = next; paint(); } }
    catch (e) {
      if (seq === current && e.status !== 401 && e.status !== 403) root.replaceChildren(h('a', { href: '#insights', text: '← Back to Insights' }),
        h('p', { class: 'error', text: `Could not load funnel: ${e.message}` }), button('Try again', load));
      throw e;
    }
  }
  return () => load().catch(() => {});
};
