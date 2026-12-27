// Хранилище данных. Два варианта с одинаковыми методами:
// cloudStore — Google-вход и Firebase, demoStore — только этот телефон.
import { firebaseConfig } from './config.js';

const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';

export const newCode = () => {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1e9;
  return String(n).padStart(9, '0');
};

const emptyState = () => ({
  ready: false, user: null, code: '', theme: '', family: null, entries: [], invites: []
});

export async function createStore(onChange) {
  return firebaseConfig.apiKey ? cloudStore(onChange) : demoStore(onChange);
}

/* ---------- Firebase ---------- */
async function cloudStore(onChange) {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(SDK + 'firebase-app.js'),
    import(SDK + 'firebase-auth.js'),
    import(SDK + 'firebase-firestore.js')
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  const db = F.getFirestore(app);
  const state = emptyState();
  const emit = () => onChange(state);
  const ref = (col, id) => F.doc(db, col, id);

  let subs = [], familySubs = [], familyId = '';
  const buckets = { mine: [], direct: [], family: [] };

  const rebuild = () => {
    const map = new Map();
    Object.values(buckets).flat().forEach(e => map.set(e.id, e));
    state.entries = [...map.values()];
    emit();
  };
  const rows = snap => snap.docs.map(d => ({ ...d.data(), id: d.id }));
  const fail = e => { console.error(e); onChange(state, e); };

  const stopFamily = () => {
    familySubs.forEach(u => u());
    familySubs = []; familyId = '';
    state.family = null; buckets.family = [];
  };
  const stopAll = () => {
    subs.forEach(u => u()); subs = [];
    stopFamily();
    buckets.mine = []; buckets.direct = [];
  };

  function watchFamily(fid) {
    if (fid === familyId) return;
    stopFamily();
    familyId = fid;
    if (!fid) return rebuild();
    const uid = state.user.uid;
    const lost = () => {
      // нас убрали из семьи — очищаем ссылку на неё, если она всё ещё ведёт туда
      if (familyId !== fid) return;
      stopFamily(); rebuild();
      F.runTransaction(db, async tx => {
        const me = await tx.get(ref('users', uid));
        if (me.data()?.familyId === fid) tx.update(me.ref, { familyId: '' });
      }).catch(fail);
    };
    let listening = false;
    familySubs.push(F.onSnapshot(ref('families', fid), snap => {
      const d = snap.data();
      if (!d || !d.members.includes(state.user.uid)) return lost();
      state.family = {
        id: fid, owner: d.owner,
        members: d.members.map(uid => ({ uid, name: d.profiles[uid]?.name || 'Участник', photo: d.profiles[uid]?.photo || '' }))
      };
      if (!listening) {
        listening = true;
        familySubs.push(F.onSnapshot(
          F.query(F.collection(db, 'entries'), F.where('familyId', '==', fid), F.where('visibility', '==', 'family')),
          s => { buckets.family = rows(s); rebuild(); }, e => console.warn(e)));
      }
      emit();
    }, lost));
  }

  async function createProfile(u) {
    for (let i = 0; i < 5; i++) {
      const code = newCode();
      const done = await F.runTransaction(db, async tx => {
        if ((await tx.get(ref('users', u.uid))).exists()) return true;
        if ((await tx.get(ref('codes', code))).exists()) return false;
        tx.set(ref('codes', code), { uid: u.uid, name: u.name });
        tx.set(ref('users', u.uid), { code, familyId: '', theme: state.theme || 'onyx' });
        return true;
      });
      if (done) return;
    }
    throw new Error('Не удалось создать код, попробуйте ещё раз');
  }

  A.onAuthStateChanged(auth, async user => {
    stopAll();
    Object.assign(state, emptyState(), { ready: true });
    if (!user) return emit();
    const me = { uid: user.uid, name: (user.displayName || 'Без имени').slice(0, 60), email: user.email || '', photo: user.photoURL || '' };
    state.user = me;
    emit();
    try {
      await createProfile(me);
      subs.push(F.onSnapshot(ref('users', me.uid), { includeMetadataChanges: true }, snap => {
        const d = snap.data();
        if (!d) return;
        state.code = d.code; state.theme = d.theme;
        // семью подключаем только после того, как сервер подтвердил изменение
        if (!snap.metadata.hasPendingWrites) watchFamily(d.familyId || '');
        emit();
      }, fail));
      subs.push(F.onSnapshot(F.query(F.collection(db, 'entries'), F.where('owner', '==', me.uid)),
        s => { buckets.mine = rows(s); rebuild(); }, fail));
      subs.push(F.onSnapshot(F.query(F.collection(db, 'entries'), F.where('to', '==', me.uid)),
        s => { buckets.direct = rows(s); rebuild(); }, fail));
      subs.push(F.onSnapshot(F.query(F.collection(db, 'invites'), F.where('to', '==', me.uid)),
        s => { state.invites = rows(s); emit(); }, fail));
    } catch (e) { fail(e); }
  }, fail);

  const myProfile = () => ({ name: state.user.name, photo: state.user.photo });

  async function ensureFamily() {
    if (state.family) return state.family.id;
    const uid = state.user.uid;
    const doc = F.doc(F.collection(db, 'families'));
    const batch = F.writeBatch(db);
    batch.set(doc, { owner: uid, members: [uid], profiles: { [uid]: myProfile() } });
    batch.update(ref('users', uid), { familyId: doc.id });
    await batch.commit();
    return doc.id;
  }

  // Добавляет в batch выход из текущей семьи.
  function leaveInto(batch) {
    const uid = state.user.uid, fam = state.family;
    // мои общие записи становятся личными, чтобы старая семья их больше не видела
    buckets.mine.filter(e => e.visibility === 'family').forEach(e =>
      batch.update(ref('entries', e.id), { visibility: 'private', familyId: '' }));
    const rest = fam.members.filter(m => m.uid !== uid);
    const change = { members: F.arrayRemove(uid), [`profiles.${uid}`]: F.deleteField() };
    if (fam.owner === uid && rest.length) change.owner = rest[0].uid;
    batch.update(ref('families', fam.id), change);
  }

  async function commitLeaving(batch) {
    const old = familyId;
    stopFamily(); rebuild();
    try { await batch.commit(); }
    catch (e) { watchFamily(old); throw e; }
  }

  return {
    mode: 'cloud',
    state,
    signIn: () => A.signInWithPopup(auth, new A.GoogleAuthProvider()),
    signOut: () => A.signOut(auth),
    setTheme: theme => F.updateDoc(ref('users', state.user.uid), { theme }),
    async saveEntry(entry) {
      const { id, ...data } = entry;
      const doc = id ? ref('entries', id) : F.doc(F.collection(db, 'entries'));
      await F.setDoc(doc, data);
    },
    deleteEntry: id => F.deleteDoc(ref('entries', id)),
    markRead: id => F.updateDoc(ref('entries', id), { read: true }),
    async findByCode(code) {
      const snap = await F.getDoc(ref('codes', code));
      return snap.exists() ? snap.data() : null;
    },
    async invite(person) {
      const familyId = await ensureFamily();
      await F.setDoc(ref('invites', `${familyId}_${person.uid}`), {
        familyId, from: state.user.uid, fromName: state.user.name, to: person.uid
      });
    },
    async accept(inv) {
      const uid = state.user.uid;
      const batch = F.writeBatch(db);
      if (state.family && state.family.id !== inv.familyId) leaveInto(batch);
      batch.update(ref('families', inv.familyId), { members: F.arrayUnion(uid), [`profiles.${uid}`]: myProfile() });
      batch.update(ref('users', uid), { familyId: inv.familyId });
      batch.delete(ref('invites', inv.id));
      await commitLeaving(batch);
    },
    decline: inv => F.deleteDoc(ref('invites', inv.id)),
    async leaveFamily() {
      const batch = F.writeBatch(db);
      leaveInto(batch);
      batch.update(ref('users', state.user.uid), { familyId: '' });
      await commitLeaving(batch);
    },
    removeMember: uid => F.updateDoc(ref('families', state.family.id), {
      members: F.arrayRemove(uid), [`profiles.${uid}`]: F.deleteField()
    })
  };
}

/* ---------- Демо-режим ---------- */
function demoStore(onChange) {
  const KEY = 'calimetki-demo';
  const state = emptyState();
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  Object.assign(state, saved, { ready: true, invites: [] });

  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch { throw new Error('В демо-режиме закончилось место. Удалите часть фото.'); }
  };
  const commit = () => { persist(); onChange(state); };
  const me = () => ({ uid: 'me', name: 'Вы', email: 'демо-режим', photo: '' });

  return {
    mode: 'demo',
    state,
    async signIn() {
      state.user = me(); state.code ||= newCode(); state.theme ||= 'onyx';
      commit();
    },
    async signOut() { state.user = null; commit(); },
    async setTheme(theme) { state.theme = theme; commit(); },
    async saveEntry(entry) {
      const before = state.entries;
      const e = { ...entry, id: entry.id || crypto.randomUUID() };
      state.entries = [...before.filter(x => x.id !== e.id), e];
      try { commit(); } catch (err) { state.entries = before; throw err; }
    },
    async deleteEntry(id) { state.entries = state.entries.filter(e => e.id !== id); commit(); },
    async markRead(id) { state.entries.forEach(e => { if (e.id === id) e.read = true; }); commit(); },
    async findByCode(code) { return { uid: 'demo-' + code, name: 'Близкий (демо)' }; },
    async invite(person) {
      state.family ||= { id: 'demo', owner: 'me', members: [{ uid: 'me', name: 'Вы', photo: '' }] };
      if (!state.family.members.some(m => m.uid === person.uid))
        state.family.members.push({ uid: person.uid, name: person.name, photo: '' });
      commit();
    },
    async accept() {},
    async decline() {},
    async leaveFamily() {
      state.family = null;
      state.entries.forEach(e => { if (e.visibility === 'family') Object.assign(e, { visibility: 'private', familyId: '' }); });
      commit();
    },
    async removeMember(uid) { state.family.members = state.family.members.filter(m => m.uid !== uid); commit(); }
  };
}
