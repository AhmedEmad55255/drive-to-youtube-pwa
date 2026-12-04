(() => {
  'use strict';

  const SCOPES = 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/youtube.upload';
  const CHUNK_SIZE = 8 * 1024 * 1024; // multiple of YouTube's 256 KiB alignment
  const MAX_HISTORY = 30;
  const KEY_CLIENT = 'maswada.oauth.clientId';
  const KEY_HISTORY = 'maswada.upload.history';
  let accessToken = null;
  let tokenExpiresAt = 0;
  let tokenClient = null;
  let busy = false;
  let currentPhase = '';
  let isDone = false;

  const $ = (id) => document.getElementById(id);
  const els = {
    clientId: $('clientId'), saveClientId: $('saveClientId'), removeClientId: $('removeClientId'), settingsState: $('settingsState'),
    signIn: $('signInButton'), disconnect: $('disconnectButton'), connection: $('connectionPill'), setupNotice: $('setupNotice'),
    driveUrl: $('driveUrl'), thumbnailUrl: $('thumbnailUrl'), title: $('videoTitle'), description: $('videoDescription'), tags: $('videoTags'),
    privacy: $('privacy'), kids: $('madeForKids'), upload: $('uploadButton'), titleCount: $('titleCount'),
    modal: $('progressModal'), stage: $('progressStage'), progressTitle: $('progressTitle'), progressMessage: $('progressMessage'),
    progressBar: $('progressBar'), progressPercent: $('progressPercent'), progressBytes: $('progressBytes'), modalStatus: $('modalStatus'),
    modalLoader: $('modalLoader'), closeModal: $('closeModal'), dismiss: $('dismissProgress'), success: $('successCard'),
    successTitle: $('successTitle'), successId: $('successId'), studio: $('studioLink'), history: $('historyList'),
    clearHistory: $('clearHistory'), toastStack: $('toastStack'), origin: $('originDisplay')
  };

  function loadSettings() {
    const id = localStorage.getItem(KEY_CLIENT) || '';
    els.clientId.value = id;
    els.origin.textContent = location.origin;
    els.setupNotice.classList.toggle('hidden', Boolean(id));
    els.settingsState.textContent = id ? 'تم حفظ Client ID على هذا الجهاز.' : '';
    updateConnection();
    renderHistory();
  }

  function updateConnection() {
    const connected = Boolean(accessToken && Date.now() < tokenExpiresAt);
    els.connection.classList.toggle('connected', connected);
    els.connection.querySelector('span').textContent = connected ? 'Google متصل' : 'غير متصل';
    els.signIn.textContent = connected ? 'تم الاتصال بحساب Google' : 'المتابعة باستخدام Google';
    if (connected) {
      els.signIn.disabled = true;
      els.signIn.setAttribute('aria-label', 'تم الاتصال بحساب Google');
    } else {
      els.signIn.disabled = false;
      els.signIn.removeAttribute('aria-label');
    }
  }

  function getClientId() {
    return (localStorage.getItem(KEY_CLIENT) || '').trim();
  }

  function toast(message, kind = '', duration = 4200) {
    const node = document.createElement('div');
    node.className = `toast ${kind}`.trim();
    node.textContent = message;
    els.toastStack.append(node);
    window.setTimeout(() => node.remove(), duration);
  }

  function setBusy(value) {
    busy = value;
    els.upload.disabled = value;
    els.upload.querySelector('span:nth-child(2)').textContent = value ? 'جارٍ الرفع…' : 'رفع إلى YouTube كمسوّدة';
  }

  function showModal() {
    isDone = false;
    els.modal.classList.remove('hidden');
    els.closeModal.classList.add('hidden');
    els.dismiss.classList.add('hidden');
    els.success.classList.add('hidden');
    els.modalStatus.className = 'modal-status';
    els.modalStatus.textContent = '';
    els.modalLoader.classList.remove('done');
    setProgress(0, '');
  }

  function setProgress(percent, bytes = '') {
    const safe = Math.max(0, Math.min(100, percent));
    els.progressBar.style.width = `${safe}%`;
    els.progressPercent.textContent = `${Math.floor(safe)}%`;
    els.progressBytes.textContent = bytes;
  }

  function finishModal() {
    isDone = true;
    els.modalLoader.classList.add('done');
    els.closeModal.classList.remove('hidden');
    els.dismiss.classList.remove('hidden');
    els.dismiss.textContent = 'تم';
  }

  function closeModal() {
    if (!busy) els.modal.classList.add('hidden');
  }

  function setStage(stage, title, message) {
    currentPhase = stage;
    els.stage.textContent = stage;
    els.progressTitle.textContent = title;
    els.progressMessage.textContent = message;
    els.modalStatus.className = 'modal-status';
    els.modalStatus.textContent = '';
    setProgress(0, '');
  }

  function parseDriveId(raw) {
    const value = (raw || '').trim();
    if (!value) return '';
    if (/^[\w-]{10,}$/.test(value)) return value;
    try {
      const url = new URL(value);
      const fromQuery = url.searchParams.get('id');
      const match = url.pathname.match(/\/file\/d\/([\w-]+)/) || url.pathname.match(/\/document\/d\/([\w-]+)/);
      const id = fromQuery || (match && match[1]);
      return id && /^[\w-]{10,}$/.test(id) ? id : '';
    } catch {
      return '';
    }
  }

  function requireToken() {
    if (!accessToken || Date.now() >= tokenExpiresAt) {
      accessToken = null;
      updateConnection();
      throw new Error('انتهت جلسة Google. سجّل الدخول مرة أخرى للمتابعة.');
    }
    return accessToken;
  }

  async function apiError(response, service) {
    let detail = '';
    try {
      const body = await response.json();
      detail = body?.error?.message || body?.error_description || '';
    } catch { /* response may be empty or non-JSON */ }
    const status = response.status;
    if (status === 401) return new Error('انتهت صلاحية اتصال Google. أعد تسجيل الدخول ثم حاول مرة أخرى.');
    if (status === 403) {
      if (/quota|dailyLimit|uploadLimit/i.test(detail)) return new Error('رفض YouTube العملية بسبب حدّ الحصة أو الرفع اليومي. تحقق من حصة مشروع Google Cloud وحالة القناة.');
      if (/accessNotConfigured|has not been used|disabled/i.test(detail)) return new Error(`لم يتم تفعيل ${service} في مشروع Google Cloud بعد. فعّل API المطلوبة في صفحة الإعدادات.`);
      if (/youtubeSignupRequired|channel/i.test(detail)) return new Error('تعذر العثور على قناة YouTube مؤهلة لحسابك. تحقق من القناة ثم حاول مجددًا.');
      return new Error(detail || `رفضت Google الطلب (${status}). تحقق من صلاحيات OAuth وإعدادات المشروع.`);
    }
    if (status === 404) return new Error('لم يُعثر على ملف Drive. تأكد من الرابط وأن الحساب المسجل يستطيع الوصول إليه.');
    if (status === 429) return new Error('أرسلت طلبات كثيرة بسرعة. انتظر قليلًا ثم حاول مجددًا.');
    return new Error(detail || `تعذّر الاتصال بـ${service} (HTTP ${status}).`);
  }

  async function driveMetadata(fileId) {
    const token = requireToken();
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('fields', 'id,name,mimeType,size');
    url.searchParams.set('supportsAllDrives', 'true');
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw await apiError(response, 'Google Drive API');
    return response.json();
  }

  function formatBytes(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} بايت`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let n = bytes / 1024;
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 100 ? 0 : 1)} ${units[i]}`;
  }

  async function downloadDriveFile(fileId, expectedSize = 0) {
    const token = requireToken();
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('alt', 'media');
    url.searchParams.set('supportsAllDrives', 'true');
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw await apiError(response, 'Google Drive API');
    const headerSize = Number(response.headers.get('content-length')) || expectedSize || 0;
    const contentType = response.headers.get('content-type') || 'video/mp4';
    if (!response.body || !response.body.getReader) {
      const blob = await response.blob();
      setProgress(100, formatBytes(blob.size));
      return new Blob([blob], { type: contentType });
    }
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      const percent = headerSize ? (received / headerSize) * 100 : 0;
      setProgress(percent, headerSize ? `${formatBytes(received)} من ${formatBytes(headerSize)}` : `${formatBytes(received)} تم تنزيلها`);
    }
    if (!received) throw new Error('الملف الذي عاد من Drive فارغ. تحقق من أن الرابط يشير إلى فيديو.');
    setProgress(100, formatBytes(received));
    return new Blob(chunks, { type: contentType });
  }

  function xhrPut(url, blob, headers, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url, true);
      xhr.timeout = 0;
      Object.entries(headers).forEach(([name, value]) => xhr.setRequestHeader(name, value));
      xhr.upload.onprogress = (event) => onProgress?.(event.loaded, event.total || blob.size);
      xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText, range: xhr.getResponseHeader('Range') });
      xhr.onerror = () => reject(new Error('انقطع اتصال الشبكة أثناء الرفع. أبقِ الصفحة مفتوحة وتحقق من الاتصال قبل إعادة المحاولة.'));
      xhr.onabort = () => reject(new Error('أُوقف طلب الرفع قبل اكتماله.'));
      xhr.ontimeout = () => reject(new Error('انتهت مهلة الرفع. تحقق من اتصالك ثم حاول مجددًا.'));
      xhr.send(blob);
    });
  }

  async function createResumableSession(metadata, blob) {
    const token = requireToken();
    const url = new URL('https://www.googleapis.com/upload/youtube/v3/videos');
    url.searchParams.set('uploadType', 'resumable');
    url.searchParams.set('part', 'snippet,status');
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(blob.size),
        'X-Upload-Content-Type': blob.type || 'application/octet-stream'
      },
      body: JSON.stringify(metadata)
    });
    if (!response.ok) throw await apiError(response, 'YouTube Data API');
    const sessionUrl = response.headers.get('Location');
    if (!sessionUrl) throw new Error('لم تُرجع Google عنوان جلسة الرفع. أعد المحاولة وتأكد من تفعيل YouTube Data API v3.');
    return sessionUrl;
  }

  async function putResumable(sessionUrl, blob) {
    const total = blob.size;
    let offset = 0;
    while (offset < total) {
      const endExclusive = Math.min(offset + CHUNK_SIZE, total);
      const chunk = blob.slice(offset, endExclusive);
      const headers = {
        'Content-Type': blob.type || 'application/octet-stream',
        'Content-Range': `bytes ${offset}-${endExclusive - 1}/${total}`
      };
      let result;
      try {
        result = await xhrPut(sessionUrl, chunk, headers, (loaded) => {
          const percent = ((offset + loaded) / total) * 100;
          setProgress(percent, `${formatBytes(Math.min(offset + loaded, total))} من ${formatBytes(total)}`);
        });
      } catch (error) {
        throw error;
      }
      if (result.status === 308) {
        offset = endExclusive;
        continue;
      }
      if (result.status >= 200 && result.status < 300) {
        let data;
        try { data = JSON.parse(result.text); } catch { data = null; }
        if (!data?.id) throw new Error('اكتمل رد الرفع لكن لم يصل Video ID من YouTube. افحص قناتك في Studio قبل إعادة الرفع.');
        setProgress(100, formatBytes(total));
        return data;
      }
      let detail = '';
      try { detail = JSON.parse(result.text)?.error?.message || ''; } catch { /* no JSON */ }
      if (result.status === 401) throw new Error('انتهت صلاحية Google أثناء النقل. افحص قناتك في Studio فقد يكون الفيديو قد وصل بالفعل.');
      if (result.status === 403) throw new Error(detail || 'رفض YouTube الرفع. تحقق من تفعيل API ومن صلاحيات الحساب وحصة المشروع.');
      if (result.status === 0) throw new Error('انقطع الاتصال بخدمة الرفع. افحص YouTube Studio قبل بدء محاولة جديدة.');
      throw new Error(detail || `تعذر إكمال رفع الفيديو (HTTP ${result.status}).`);
    }
    throw new Error('انتهى نقل الملف دون تأكيد نهائي من YouTube. افحص صفحة Studio قبل إعادة المحاولة.');
  }

  async function uploadThumbnail(videoId, fileId) {
    const blob = await downloadDriveFile(fileId, 0);
    if (blob.size > 2 * 1024 * 1024) throw new Error('الصورة المصغّرة أكبر من الحد المعتاد (2 MB).');
    if (!/^image\/(jpeg|png|gif)$/.test(blob.type)) throw new Error('الصورة المصغّرة يجب أن تكون JPG أو PNG أو GIF.');
    const token = requireToken();
    const url = new URL('https://www.googleapis.com/upload/youtube/v3/thumbnails/set');
    url.searchParams.set('videoId', videoId);
    url.searchParams.set('uploadType', 'media');
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': blob.type },
      body: blob
    });
    if (!response.ok) throw await apiError(response, 'YouTube thumbnails API');
  }

  function parseTags(raw) {
    return raw.split(/[,،]/).map((tag) => tag.trim()).filter(Boolean).slice(0, 30);
  }

  function getHistory() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY_HISTORY) || '[]');
      return Array.isArray(data) ? data : [];
    } catch { return []; }
  }

  function saveHistory(item) {
    const data = [item, ...getHistory().filter((entry) => entry.id !== item.id)].slice(0, MAX_HISTORY);
    localStorage.setItem(KEY_HISTORY, JSON.stringify(data));
    renderHistory();
  }

  function formatDate(value) {
    try { return new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)); }
    catch { return ''; }
  }

  function renderHistory() {
    if (!els.history) return;
    const items = getHistory();
    if (!items.length) {
      els.history.innerHTML = '<div class="empty-state"><span class="empty-icon"><svg viewBox="0 0 24 24"><path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg></span><b>لا توجد فيديوهات في السجل بعد</b><p>ستظهر هنا الفيديوهات التي ترفعها من هذا الجهاز.</p></div>';
      els.clearHistory.disabled = true;
      return;
    }
    els.clearHistory.disabled = false;
    els.history.replaceChildren(...items.map((item) => {
      const row = document.createElement('article');
      row.className = 'history-item';
      const thumb = document.createElement('div');
      thumb.className = 'history-thumb';
      thumb.innerHTML = '<svg viewBox="0 0 24 24"><path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8ZM9.6 15.6V8.4L15.8 12l-6.2 3.6Z"/></svg>';
      const info = document.createElement('div');
      info.className = 'history-info';
      const title = document.createElement('b');
      title.textContent = item.title || 'فيديو بلا عنوان';
      const date = document.createElement('small');
      date.textContent = `${formatDate(item.date)} · ${item.privacy === 'unlisted' ? 'غير مدرج' : 'خاص'}`;
      const badge = document.createElement('span');
      badge.className = 'history-badge';
      badge.textContent = '● مرفوع للمراجعة';
      info.append(title, date, badge);
      const link = document.createElement('a');
      link.className = 'outline-button history-link';
      link.href = item.studioUrl;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'فتح في Studio ↗';
      row.append(thumb, info, link);
      return row;
    }));
  }

  function friendlyError(error) {
    const message = String(error?.message || error || 'حدث خطأ غير متوقع.');
    if (/Failed to fetch|NetworkError|Load failed/i.test(message)) return 'تعذر الوصول إلى Google. تحقق من اتصال الإنترنت، وإعداد Authorized JavaScript origins، ثم حاول مجددًا.';
    if (/quotaExceeded|uploadLimitExceeded/i.test(message)) return 'بلغ مشروع Google Cloud حد الرفع أو الحصة المتاحة. تحقق من لوحة الحصص في Google Cloud.';
    return message;
  }

  async function handleUpload() {
    if (busy) return;
    if (!getClientId()) {
      toast('أضف OAuth Client ID واحفظه من صفحة الإعدادات أولًا.', 'error');
      navigate('settings');
      return;
    }
    if (!accessToken || Date.now() >= tokenExpiresAt) {
      toast('سجّل الدخول بحساب Google قبل رفع الفيديو.', 'error');
      return;
    }
    const videoId = parseDriveId(els.driveUrl.value);
    const thumbnailId = els.thumbnailUrl.value.trim() ? parseDriveId(els.thumbnailUrl.value) : '';
    const title = els.title.value.trim();
    if (!videoId) { els.driveUrl.focus(); toast('أدخل رابط Google Drive صالحًا أو معرّف الملف.', 'error'); return; }
    if (els.thumbnailUrl.value.trim() && !thumbnailId) { els.thumbnailUrl.focus(); toast('رابط الصورة المصغّرة لا يبدو رابط Drive صالحًا.', 'error'); return; }
    if (!title) { els.title.focus(); toast('أدخل عنوان الفيديو قبل الرفع.', 'error'); return; }

    setBusy(true);
    showModal();
    try {
      setStage('التحقق', 'نتحقق من ملف Drive', 'نقرأ اسم الملف وحجمه قبل تنزيله.');
      const meta = await driveMetadata(videoId);
      if (meta.mimeType?.startsWith('application/vnd.google-apps.')) throw new Error('هذا رابط لمستند Google وليس ملف فيديو قابلًا للتنزيل. اختر فيديو مثل MP4 من Drive.');
      const expectedSize = Number(meta.size) || 0;
      if (expectedSize > 0) {
        els.progressMessage.textContent = `${meta.name || 'الفيديو'} · ${formatBytes(expectedSize)}. لا تغلق الصفحة أثناء النقل.`;
      }

      setStage('التنزيل من Drive', 'جارٍ تنزيل الفيديو', 'يبقى الملف داخل ذاكرة المتصفح إلى أن يكتمل رفعه إلى YouTube.');
      const videoBlob = await downloadDriveFile(videoId, expectedSize);
      const mimeType = meta.mimeType && meta.mimeType.startsWith('video/') ? meta.mimeType : videoBlob.type.startsWith('video/') ? videoBlob.type : 'application/octet-stream';
      const tags = parseTags(els.tags.value);
      const privacy = els.privacy.value;
      const payload = {
        snippet: { title: title.slice(0, 100), description: els.description.value.trim().slice(0, 5000), ...(tags.length ? { tags } : {}) },
        status: { privacyStatus: privacy, selfDeclaredMadeForKids: Boolean(els.kids.checked) }
      };

      setStage('الرفع إلى YouTube', 'جارٍ رفع الفيديو', 'نقل آمن على دفعات. اترك التطبيق مفتوحًا حتى يظهر التأكيد.');
      const sessionUrl = await createResumableSession(payload, new Blob([videoBlob], { type: mimeType }));
      const uploaded = await putResumable(sessionUrl, new Blob([videoBlob], { type: mimeType }));
      const studioUrl = `https://studio.youtube.com/video/${encodeURIComponent(uploaded.id)}/edit`;
      let thumbnailWarning = '';
      if (thumbnailId) {
        try {
          setStage('الصورة المصغّرة', 'الفيديو رُفع — نضيف الصورة', 'يتم الآن إرسال الصورة الاختيارية إلى YouTube.');
          await uploadThumbnail(uploaded.id, thumbnailId);
        } catch (error) {
          thumbnailWarning = `تعذر رفع الصورة المصغّرة: ${friendlyError(error)}`;
        }
      }
      saveHistory({ id: uploaded.id, title, date: new Date().toISOString(), privacy, studioUrl });
      els.progressStage.textContent = 'اكتمل الرفع';
      els.progressTitle.textContent = thumbnailWarning ? 'تم رفع الفيديو مع تنبيه' : 'تم رفع الفيديو بنجاح';
      els.progressMessage.textContent = thumbnailWarning ? thumbnailWarning : 'الفيديو محفوظ كمسوّدة. راجعه وانشره يدويًا من YouTube Studio.';
      els.modalStatus.textContent = '';
      setProgress(100, formatBytes(videoBlob.size));
      els.successTitle.textContent = title;
      els.successId.textContent = `Video ID: ${uploaded.id}`;
      els.studio.href = studioUrl;
      els.success.classList.remove('hidden');
      finishModal();
      if (thumbnailWarning) toast('رُفع الفيديو، لكن لم تكتمل الصورة المصغّرة. يمكنك إضافتها لاحقًا من Studio.', 'error', 6500);
      els.driveUrl.value = '';
      els.thumbnailUrl.value = '';
      els.title.value = '';
      els.description.value = '';
      els.tags.value = '';
      els.titleCount.textContent = '0 / 100';
    } catch (error) {
      els.progressTitle.textContent = 'تعذر إكمال الرفع';
      els.modalStatus.className = 'modal-status error';
      els.modalStatus.textContent = friendlyError(error);
      els.modalLoader.classList.add('done');
      els.progressStage.textContent = 'حدث خطأ';
      els.closeModal.classList.remove('hidden');
      els.dismiss.classList.remove('hidden');
      els.dismiss.textContent = 'إغلاق';
    } finally {
      setBusy(false);
    }
  }

  function beginGoogleSignIn() {
    if (!getClientId()) {
      toast('احفظ OAuth Client ID في الإعدادات أولًا.', 'error');
      navigate('settings');
      return;
    }
    if (!window.google?.accounts?.oauth2) {
      toast('تعذر تحميل خدمة تسجيل الدخول من Google. تحقق من الاتصال ثم أعد تحميل الصفحة.', 'error', 6000);
      return;
    }
    try {
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: getClientId(),
        scope: SCOPES,
        callback: (response) => {
          if (response.error) {
            toast(response.error_description || 'لم يكتمل تسجيل الدخول إلى Google.', 'error', 6000);
            return;
          }
          accessToken = response.access_token;
          tokenExpiresAt = Date.now() + (Number(response.expires_in || 3600) * 1000) - 30000;
          updateConnection();
          toast('تم الاتصال بحساب Google. يمكنك الآن رفع الفيديو.', 'success');
        },
        error_callback: (error) => {
          const detail = error?.type === 'popup_closed' ? 'أُغلقت نافذة Google قبل إكمال تسجيل الدخول.' : 'تعذر فتح نافذة Google. اسمح بالنوافذ المنبثقة ثم حاول مجددًا.';
          toast(detail, 'error', 6000);
        }
      });
      tokenClient.requestAccessToken();
    } catch (error) {
      toast(friendlyError(error), 'error', 6000);
    }
  }

  function navigate(page) {
    document.querySelectorAll('.page').forEach((node) => node.classList.toggle('active', node.id === `page-${page}`));
    document.querySelectorAll('.nav-item').forEach((node) => node.classList.toggle('active', node.dataset.page === page));
    if (page === 'history') renderHistory();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  let driveFiles = [];
  let publishRecords = [];
  let selectedDriveVideo = null;

  function normalizeMatchText(value) {
    return String(value || '').toLowerCase().replace(/\.(mp4|mov|mkv|webm|m4v)$/i, '')
      .replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function parsePublishTxt(raw) {
    const source = String(raw || '').replace(/^\uFEFF/, '').replace(/\r/g, '');
    const chunks = source.split(/(?=^.+\s-\sبيانات النشر\s*$)/m).map(x => x.trim()).filter(Boolean);
    const records = chunks.length ? chunks : [source];
    return records.map((chunk, index) => {
      const lines = chunk.split('\n');
      const header = lines.find(line => /بيانات النشر/.test(line)) || '';
      const readField = (label, stops) => {
        const start = lines.findIndex(line => new RegExp('^\\s*' + label + '\\s*[:：]', 'i').test(line));
        if (start < 0) return '';
        const first = lines[start].replace(new RegExp('^\\s*' + label + '\\s*[:：]\\s*', 'i'), '').trim();
        const out = first ? [first] : [];
        for (let i = start + 1; i < lines.length; i++) {
          if (stops.some(stop => new RegExp('^\\s*' + stop + '\\s*[:：]', 'i').test(lines[i]))) break;
          if (/^[-=]{3,}$/.test(lines[i].trim())) continue;
          out.push(lines[i]);
        }
        return out.join('\n').trim();
      };
      const title = readField('العنوان', ['الوصف','المصادر','التاجات','التعليق المثبت','التعليق المثبّت']);
      const description = readField('الوصف', ['المصادر','التاجات','التعليق المثبت','التعليق المثبّت']);
      const sources = readField('المصادر', ['التاجات','التعليق المثبت','التعليق المثبّت']).split('\n').filter(line => !line.trim().startsWith('#')).join('\n').trim();
      const tags = readField('التاجات', ['التعليق المثبت','التعليق المثبّت']);
      const pinnedComment = readField('التعليق المثبّت', []);
      const hashtags = (chunk.match(/#[\p{L}\p{N}_]+/gu) || []).join(' ');
      const sourceText = sources ? '\n\nالمصادر:\n' + sources : '';
      return {
        id: 'record-' + index,
        header: header.replace(/\s*-\s*بيانات النشر\s*$/, '').trim(),
        title,
        description: [description, sourceText.trim(), hashtags].filter(Boolean).join('\n\n'),
        tags: tags.split(/[,،\n]/).map(x => x.trim()).filter(Boolean).join(', '),
        pinnedComment,
        hashtags
      };
    }).filter(record => record.title || record.description);
  }

  function matchRecordToVideo(video, records) {
    if (!video || !Array.isArray(records) || !records.length) return null;
    const ignored = new Set(['حلقة','فيديو','نسخة','نهائي','النهائية','جديد','جديدة','video','episode','final','copy','export','render','new']);
    const tokens = (value) => normalizeMatchText(value).split(' ').filter(word => word.length > 1 && !ignored.has(word));
    const fileTokens = [...new Set(tokens(video.name))];
    // A generic filename such as "حلقة.mp4" is never enough to identify an episode.
    if (fileTokens.length < 2) return null;
    const candidates = records.map(record => {
      const recordTokens = [...new Set(tokens((record.header || '') + ' ' + (record.title || '')))];
      if (recordTokens.length < 2) return null;
      const shared = fileTokens.filter(word => recordTokens.includes(word)).length;
      const coverage = shared / fileTokens.length;
      if (coverage < 0.9 || shared < 2) return null;
      return { record, score: Math.min(1, coverage), shared };
    }).filter(Boolean).sort((x, y) => y.score - x.score || y.shared - x.shared);
    if (!candidates.length) return null;
    if (candidates.length > 1 && candidates[0].score - candidates[1].score < 0.12) return null;
    const winner = candidates[0];
    // Never silently reuse one TXT record for multiple Drive videos.
    const otherVideos = driveFiles.filter(item => item.id !== video.id && item.mimeType?.startsWith('video/'));
    const duplicateUse = otherVideos.some(other => {
      const otherTokens = [...new Set(tokens(other.name))];
      return otherTokens.length >= 2 && otherTokens.filter(word => tokens((winner.record.header || '') + ' ' + (winner.record.title || '')).includes(word)).length / otherTokens.length >= 0.9;
    });
    if (duplicateUse) return null;
    return { record: winner.record, score: winner.score };
  }

  function renderDriveVideos() {
    const list = $('driveVideoList');
    const videos = driveFiles.filter(file => file.mimeType?.startsWith('video/'));
    $('videoCount').textContent = videos.length + ' فيديو';
    if (!videos.length) {
      list.innerHTML = '<div class="empty-state compact-empty">لم يتم العثور على فيديوهات في Drive.</div>';
      return;
    }
    list.replaceChildren(...videos.map(video => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'drive-video-item' + (selectedDriveVideo?.id === video.id ? ' selected' : '');
      const name = document.createElement('b'); name.textContent = video.name;
      const meta = document.createElement('small'); meta.textContent = formatBytes(video.size) + ' · ' + (video.mimeType.split('/')[1] || 'video');
      const match = matchRecordToVideo(video, publishRecords);
      const state = document.createElement('span'); state.className = 'match-chip';
      state.textContent = match ? 'بيانات مرشحة ' + Math.round(match.score * 100) + '%' : 'بانتظار المطابقة';
      button.append(name, meta, state);
      button.addEventListener('click', () => selectDriveVideo(video));
      return button;
    }));
  }

  function showPublishPreview(record, match) {
    const preview = $('publishPreview');
    preview.replaceChildren();
    if (!record) {
      preview.innerHTML = '<p class="field-hint">لم يتم العثور على بيانات مطابقة تلقائيًا. اختر الفيديو وراجع البيانات أو أدخلها يدويًا.</p>';
      $('matchStatus').textContent = 'غير مطابق';
      return;
    }
    $('matchStatus').textContent = match ? 'مطابقة ' + Math.round(match.score * 100) + '%' : 'بيانات مستوردة';
    const add = (label, value) => {
      const wrap = document.createElement('div'); wrap.className = 'preview-field';
      const b = document.createElement('b'); b.textContent = label;
      const p = document.createElement('p'); p.textContent = value || '—';
      wrap.append(b, p); preview.append(wrap);
    };
    add('العنوان', record.title);
    add('الوصف', record.description);
    add('التاجات', record.tags);
    add('التعليق المثبّت (للمراجعة والنسخ)', record.pinnedComment);
    const copy = document.createElement('button'); copy.className = 'outline-button'; copy.type = 'button'; copy.textContent = 'نسخ التعليق المثبّت';
    copy.disabled = !record.pinnedComment;
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(record.pinnedComment); toast('تم نسخ التعليق المثبّت.', 'success'); }
      catch { toast('تعذر النسخ تلقائيًا.', 'error'); }
    });
    preview.append(copy);
  }

  function selectDriveVideo(video) {
    selectedDriveVideo = video;
    renderDriveVideos();
    const match = matchRecordToVideo(video, publishRecords);
    els.driveUrl.value = 'https://drive.google.com/file/d/' + video.id + '/view';
    if (match) {
      els.title.value = match.record.title.slice(0, 100);
      els.description.value = match.record.description.slice(0, 5000);
      els.tags.value = match.record.tags;
      els.titleCount.textContent = els.title.value.length + ' / 100';
      showPublishPreview(match.record, match);
      toast('تم تطبيق بيانات النشر المرشحة. راجعها قبل الرفع.', 'success');
    } else {
      // Clear metadata from the previously selected video; never leave stale episode data in the form.
      els.title.value = '';
      els.description.value = '';
      els.tags.value = '';
      els.titleCount.textContent = '0 / 100';
      showPublishPreview(null, null);
      toast('تم اختيار الفيديو دون بيانات مؤكدة. أُفرغت الحقول لتجنب استخدام بيانات فيديو سابق.', 'error');
    }
  }

  async function scanDriveLibrary() {
    if (!accessToken || Date.now() >= tokenExpiresAt) { toast('سجّل الدخول إلى Google أولًا.', 'error'); return; }
    const status = $('driveScanStatus');
    const button = $('scanDriveButton');
    button.disabled = true; status.textContent = 'جارٍ فحص ملفات Drive…';
    try {
      let pageToken = '';
      const found = [];
      do {
        const url = new URL('https://www.googleapis.com/drive/v3/files');
        url.searchParams.set('q', 'trashed = false');
        url.searchParams.set('pageSize', '1000');
        url.searchParams.set('orderBy', 'name');
        url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)');
        url.searchParams.set('supportsAllDrives', 'true');
        url.searchParams.set('includeItemsFromAllDrives', 'true');
        if (pageToken) url.searchParams.set('pageToken', pageToken);
        const response = await fetch(url, { headers: { Authorization: 'Bearer ' + requireToken() } });
        if (!response.ok) throw await apiError(response, 'Google Drive API');
        const data = await response.json();
        found.push(...(data.files || []));
        pageToken = data.nextPageToken || '';
        status.textContent = 'تم فحص ' + found.length + ' ملف…';
      } while (pageToken);
      driveFiles = found.filter(file => file.mimeType?.startsWith('video/') || /\.txt$/i.test(file.name) || file.mimeType === 'text/plain');
      const textFiles = driveFiles.filter(file => /\.txt$/i.test(file.name) || file.mimeType === 'text/plain');
      const select = $('publishTxtSelect');
      select.replaceChildren(new Option(textFiles.length ? 'اختر ملف بيانات النشر' : 'لم يتم العثور على ملفات TXT', ''));
      textFiles.forEach(file => select.add(new Option(file.name, file.id)));
      $('importTxtButton').disabled = !textFiles.length;
      status.textContent = 'تم العثور على ' + driveFiles.filter(file => file.mimeType?.startsWith('video/')).length + ' فيديو و' + textFiles.length + ' ملف TXT.';
      renderDriveVideos();
    } catch (error) {
      status.textContent = friendlyError(error);
      toast(friendlyError(error), 'error', 6500);
    } finally { button.disabled = false; }
  }

  async function importPublishTxt() {
    const fileId = $('publishTxtSelect').value;
    if (!fileId) { toast('اختر ملف TXT أولًا.', 'error'); return; }
    try {
      const txtUrl = new URL('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId));
      txtUrl.searchParams.set('alt', 'media');
      txtUrl.searchParams.set('supportsAllDrives', 'true');
      const response = await fetch(txtUrl, { headers: { Authorization: 'Bearer ' + requireToken() } });
      if (!response.ok) throw await apiError(response, 'Google Drive API');
      const raw = await response.text();
      publishRecords = parsePublishTxt(raw);
      if (!publishRecords.length) throw new Error('لم أستطع استخراج بيانات النشر. تأكد من وجود عنوان: ووصف: داخل ملف TXT.');
      renderDriveVideos();
      if (selectedDriveVideo) selectDriveVideo(selectedDriveVideo);
      else if (publishRecords.length === 1 && driveFiles.filter(f => f.mimeType?.startsWith('video/')).length === 1) {
        selectDriveVideo(driveFiles.find(f => f.mimeType?.startsWith('video/')));
      } else showPublishPreview(publishRecords[0], null);
      toast('تم استيراد ' + publishRecords.length + ' مجموعة بيانات من TXT.', 'success');
    } catch (error) { toast(friendlyError(error), 'error', 6500); }
  }

  function bindEvents() {
    document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.page)));
    document.querySelectorAll('[data-go]').forEach((button) => button.addEventListener('click', () => navigate(button.dataset.go)));
    $('settingsQuick').addEventListener('click', () => navigate('settings'));
    els.saveClientId.addEventListener('click', () => {
      const id = els.clientId.value.trim();
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) {
        els.settingsState.textContent = 'صيغة Client ID غير مكتملة. استخدم المعرّف المنتهي بـ .apps.googleusercontent.com.';
        els.settingsState.style.color = '#b14d4d';
        return;
      }
      localStorage.setItem(KEY_CLIENT, id);
      els.settingsState.textContent = 'تم حفظ Client ID محليًا على هذا الجهاز.';
      els.settingsState.style.color = '#16845b';
      els.setupNotice.classList.add('hidden');
      toast('حُفظ Client ID على هذا الجهاز.', 'success');
      updateConnection();
    });
    els.removeClientId.addEventListener('click', () => {
      localStorage.removeItem(KEY_CLIENT);
      els.clientId.value = '';
      els.settingsState.textContent = 'حُذف Client ID من هذا الجهاز.';
      els.settingsState.style.color = '#16845b';
      els.setupNotice.classList.remove('hidden');
      toast('تم حذف Client ID المحلي.', 'success');
    });
    els.signIn.addEventListener('click', beginGoogleSignIn);
    els.disconnect.addEventListener('click', () => {
      accessToken = null;
      tokenExpiresAt = 0;
      tokenClient = null;
      updateConnection();
      toast('تم قطع الاتصال من هذه الجلسة.', 'success');
    });
    els.upload.addEventListener('click', handleUpload);
    $('scanDriveButton').addEventListener('click', scanDriveLibrary);
    $('importTxtButton').addEventListener('click', importPublishTxt);
    els.title.addEventListener('input', () => { els.titleCount.textContent = `${els.title.value.length} / 100`; });
    $('pasteDrive').addEventListener('click', async () => {
      try { els.driveUrl.value = await navigator.clipboard.readText(); els.driveUrl.focus(); }
      catch { els.driveUrl.focus(); toast('تعذر الوصول إلى الحافظة. الصق الرابط يدويًا في الحقل.', 'error'); }
    });
    els.clearHistory.addEventListener('click', () => {
      if (!getHistory().length) return;
      if (window.confirm('هل تريد مسح سجل الرفع المحفوظ على هذا الجهاز؟')) {
        localStorage.removeItem(KEY_HISTORY);
        renderHistory();
        toast('تم مسح السجل المحلي.', 'success');
      }
    });
    els.closeModal.addEventListener('click', closeModal);
    els.dismiss.addEventListener('click', closeModal);
    els.modal.addEventListener('click', (event) => { if (event.target === els.modal) closeModal(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !els.modal.classList.contains('hidden')) closeModal(); });
  }

  loadSettings();
  bindEvents();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Service Worker registration failed:', error)));
  }
})();
