// X Engage Edge — timeline, heat badges, AI reply generation and opt-in automation.
// Runs in MAIN world because X's React timeline and the logged-in Grok session live there.
(() => {
  'use strict';
  if (window.__xeeContentLoaded) return;
  window.__xeeContentLoaded = true;

  const SETTINGS_DEFAULTS = {
    trending: 1000,
    viral: 10000,
    badgeStyle: 'pill-solid',
    showBookmarkCount: true,
    aiProvider: 'x-grok',
    aiModel: 'grok-3-latest',
    aiBaseUrl: 'https://api.openai.com/v1',
    aiOllamaUrl: 'http://127.0.0.1:11434/api/generate',
    aiOllamaModel: 'qwen2.5:3b',
    aiSysPrompt: '你是 X 上的普通用户。按照用户指令生成自然、具体、可直接发布的候选回复；只输出候选回复正文，不要解释。',
    aiPromptTemplates: [
      { id: 'default', name: '默认评论', prompt: '[推文内容]\n\n为我生成针对该推文的{count}条评论，每条评论用代码块包裹' },
      { id: 'short', name: '短评（15字内）', prompt: '[推文内容]\n\n生成{count}条15字以内的口语短评，每条用代码块包裹' },
      { id: 'friendly', name: '友好互动', prompt: '[推文内容]\n\n生成{count}条友好、真诚的互动评论，每条用代码块包裹' },
      { id: 'question', name: '提问引导', prompt: '[推文内容]\n\n生成{count}条能引导讨论的提问式评论，每条用代码块包裹' },
    ],
    aiSelectedPromptId: 'default',
    aiTemporaryChat: true,
    aiReplyCount: 5,
    maxChars: 15,
    autoLike: false,
    autoReplyDraft: false,
    autoReplyFull: false,
    dailyReplyLimit: 20,
    dailyLikeLimit: 100,
    chineseOnly: true,
    replyDelayMinMs: 25000,
    replyDelayMaxMs: 70000,
    enterPostWaitMinMs: 8000,
    enterPostWaitMaxMs: 13000,
    followIntervalMinMs: 2000,
    followIntervalMaxMs: 5000,
    humanActionEveryMin: 3,
    humanActionEveryMax: 6,
    ownHandles: '',
    followTarget: '',
    autoFollow: false,
  };

  let settings = { ...SETTINGS_DEFAULTS };
  const tweetDataStore = new Map();
  const pendingRequests = new Map();
  const doneCache = new Map();
  const autoAttempted = new Set();
  let requestSeq = 0;
  let dailyStatus = { replyCount: 0, draftCount: 0, likeCount: 0 };
  let aiPanel = null;
  let renderQueued = false;
  let automationRunning = false;
  let automationTimer = null;

  function bridgeSend(type, payload = {}) {
    try { window.postMessage({ __xee: true, type, ...payload }, '*'); } catch (_) {}
  }

  function requestBridge(type, payload = {}, timeoutMs = 30000) {
    const requestId = `xee-${Date.now()}-${++requestSeq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingRequests.delete(requestId);
        resolve({ ok: false, error: '等待扩展响应超时，请重试。' });
      }, timeoutMs);
      pendingRequests.set(requestId, (result) => {
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        resolve(result);
      });
      bridgeSend(type, { ...payload, requestId });
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = event.data;
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'XEE_SETTINGS') {
      settings = { ...SETTINGS_DEFAULTS, ...(message.settings || {}) };
      scheduleRender();
      startAutomationLoop();
    } else if (message.type === 'XEE_AI_RESULT'
      || message.type === 'XEE_STATUS_RESULT'
      || message.type === 'XEE_DAILY_RESULT'
      || message.type === 'XEE_DONE_RESULT'
      || message.type === 'XEE_SAVE_RESULT') {
      const resolve = pendingRequests.get(message.requestId);
      if (message.type === 'XEE_STATUS_RESULT' && message.status) dailyStatus = message.status;
      if (message.type === 'XEE_DAILY_RESULT' && message.daily) dailyStatus = message.daily;
      if (resolve) resolve(message);
    } else if (message.type === 'XEE_COMMAND') {
      handleCommand(message.command);
    } else if (message.type === 'XEE_COMMAND_NOTICE') {
      const label = message.command === 'toggle-auto-like' ? '自动点赞' : '自动生成回复草稿';
      showToast(`${label}已${message.value ? '开启' : '关闭'}`, 'info');
    }
  });

  function requestSettings() { bridgeSend('XEE_REQUEST_SETTINGS'); }
  function refreshStatus() {
    requestBridge('XEE_GET_STATUS', {}, 10000).then((r) => {
      if (r?.status) dailyStatus = r.status;
    });
  }

  // --- Heat metrics -------------------------------------------------------
  function parseMetric(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
    const raw = String(value).trim().replace(/\u00a0|\u202f/g, ' ');
    if (!raw) return null;
    const match = raw.match(/([\d.,\s]+)\s*([kmb万億亿千])?/i);
    if (!match) return null;
    let numberText = match[1].trim().replace(/\s/g, '');
    const unit = String(match[2] || '').toLowerCase();
    if (!unit) {
      numberText = numberText.replace(/[,.]/g, '');
      const n = Number(numberText);
      return Number.isFinite(n) && n >= 0 ? n : null;
    }
    // Compact values use a decimal separator; comma is accepted as decimal here.
    numberText = numberText.replace(/,(?=\d{1,2}$)/, '.').replace(/,/g, '');
    const n = Number.parseFloat(numberText);
    if (!Number.isFinite(n)) return null;
    const multiplier = ['k', '千'].includes(unit) ? 1e3
      : unit === '万' ? 1e4
      : unit === 'm' ? 1e6
      : ['亿', '億'].includes(unit) ? 1e8
      : unit === 'b' ? 1e9 : 1;
    return Math.round(n * multiplier);
  }

  function snowflakeToIso(id) {
    if (!/^\d{15,20}$/.test(String(id || ''))) return '';
    try {
      const ms = Number((BigInt(id) >> 22n) + 1288834974657n);
      return Number.isFinite(ms) && ms > 1288834974657 && ms <= Date.now() + 86400000
        ? new Date(ms).toISOString() : '';
    } catch (_) { return ''; }
  }

  function normalizeCreatedAt(raw, id) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      const ms = raw < 1e12 ? raw * 1000 : raw;
      try { return new Date(ms).toISOString(); } catch (_) {}
    }
    if (typeof raw === 'string') {
      if (/^\d{10,16}$/.test(raw)) {
        const n = Number(raw);
        try { return new Date(n < 1e12 ? n * 1000 : n).toISOString(); } catch (_) {}
      }
      const date = new Date(raw);
      if (Number.isFinite(date.getTime())) return date.toISOString();
    }
    return snowflakeToIso(id);
  }

  function storeTweetData(data) {
    if (!data?.id) return;
    const old = tweetDataStore.get(String(data.id)) || {};
    tweetDataStore.set(String(data.id), {
      ...old,
      ...data,
      views: data.views === null || data.views === undefined ? old.views ?? null : data.views,
      createdAt: data.createdAt || old.createdAt || '',
      text: data.text || old.text || '',
      likes: data.likes ?? old.likes ?? 0,
      retweets: data.retweets ?? old.retweets ?? 0,
      replies: data.replies ?? old.replies ?? 0,
      bookmarks: data.bookmarks ?? old.bookmarks ?? 0,
    });
  }

  function extractTweetData(result) {
    if (!result || typeof result !== 'object') return null;
    const tweet = result.tweet || result;
    const legacy = tweet.legacy || {};
    const details = tweet.details || null;
    const counts = tweet.counts || null;
    const id = String(legacy.id_str || tweet.rest_id || tweet.id_str || '');
    if (!id) return null;

    const rawViews = tweet.views?.count
      ?? tweet.view_count?.count
      ?? tweet.view_counts?.count
      ?? tweet.ext_views?.count
      ?? tweet.views_info?.count
      ?? tweet.view_count_info?.count
      ?? counts?.views?.count
      ?? counts?.views
      ?? counts?.view_count?.count
      ?? counts?.view_count
      ?? details?.views?.count
      ?? details?.views
      ?? tweet.view_count
      ?? legacy.ext_views?.count
      ?? legacy.view_count
      ?? legacy.views_count;
    const views = parseMetric(rawViews);
    if (tweet.views?.state && tweet.views.state !== 'EnabledWithCount' && rawViews === tweet.views.count) return null;
    if (legacy.promotedMetadata || tweet.promotedMetadata || tweet.promoted_metadata) return null;

    const createdAt = normalizeCreatedAt(legacy.created_at ?? details?.created_at_ms ?? tweet.created_at, id);
    if (!createdAt && views === null) return null;
    const core = tweet.core?.user_results?.result;
    return {
      id,
      screenName: core?.legacy?.screen_name || core?.core?.screen_name || '',
      views,
      likes: parseMetric(counts?.favorite_count ?? legacy.favorite_count) ?? 0,
      retweets: parseMetric(counts?.retweet_count ?? legacy.retweet_count) ?? 0,
      replies: parseMetric(counts?.reply_count ?? legacy.reply_count) ?? 0,
      bookmarks: parseMetric(counts?.bookmark_count ?? legacy.bookmark_count) ?? 0,
      createdAt,
      text: tweet.note_tweet?.note_tweet_results?.result?.text
        || details?.full_text || legacy.full_text || tweet.full_text || '',
    };
  }

  function walkGraphql(value) {
    const stack = [value];
    const seen = new WeakSet();
    let visited = 0;
    while (stack.length && visited < 30000) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      visited += 1;
      if (node.rest_id || node.legacy?.id_str || node.tweet?.rest_id) {
        const data = extractTweetData(node);
        if (data) storeTweetData(data);
      }
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i -= 1) if (node[i] && typeof node[i] === 'object') stack.push(node[i]);
      } else {
        for (const key of Object.keys(node)) {
          const child = node[key];
          if (child && typeof child === 'object') stack.push(child);
        }
      }
    }
    scheduleRender();
  }

  if (window.__xeeNet?.onResponse) {
    window.__xeeNet.onResponse(/\/i\/api\/(graphql|1\.1)\//i, ({ response }) => {
      try {
        const copy = response?.clone?.();
        if (copy) copy.json().then(walkGraphql).catch(() => {});
        else if (response?.json) Promise.resolve(response.json()).then(walkGraphql).catch(() => {});
      } catch (_) {}
    });
  }

  function ownNodes(root, selector) {
    return Array.from(root.querySelectorAll(selector)).filter((node) => node.closest('article[data-testid="tweet"], article') === root);
  }

  function getTweetId(article) {
    const ownLinks = (selector) => ownNodes(article, selector);
    const extract = (node) => node?.getAttribute('href')?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1] || '';
    const analytics = ownLinks('a[href*="/status/"][href*="/analytics"]')[0];
    const analyticsId = extract(analytics);
    if (analyticsId) return analyticsId;
    const headerLink = ownLinks('[data-testid="User-Name"] a[href*="/status/"], time')
      .map((node) => node.matches('time') ? node.closest('a[href*="/status/"]') : node)[0];
    const headerId = extract(headerLink);
    if (headerId) return headerId;
    const links = ownLinks('a[href*="/status/"]');
    for (const link of links) {
      const id = extract(link);
      if (id && tweetDataStore.has(id)) return id;
    }
    return extract(links[0]);
  }

  function parseGroupCount(label, words) {
    const wordPattern = words.join('|');
    const m = String(label || '').match(new RegExp(`([\\d.,\\s\\u00a0\\u202f]+\\s*[kmb万億亿千]?)\\s*(?:${wordPattern})`, 'i'));
    return m ? parseMetric(m[1]) || 0 : 0;
  }

  function getTweetDataForArticle(article, id) {
    const cached = tweetDataStore.get(String(id));
    const own = (selector) => ownNodes(article, selector)[0] || null;
    const time = own('time[datetime]');
    const analytics = own(`a[href*="/status/${id}/analytics"]`);
    const group = own('[role="group"]');
    const groupLabel = group?.getAttribute('aria-label') || '';
    const createdAt = time?.getAttribute('datetime') || snowflakeToIso(id);
    const textEl = own('[data-testid="tweetText"]') || own('div[dir="auto"][lang]');
    const readButtonCount = (selector) => {
      const b = own(selector);
      return parseMetric(b?.getAttribute('aria-label') || b?.textContent) || 0;
    };
    const viewCount = parseMetric(analytics?.getAttribute('aria-label') || analytics?.textContent)
      || parseGroupCount(groupLabel, ['views?', '次觀看', '次查看', '次观看', '件の表示', '조회']);
    const dom = {
      id: String(id),
      screenName: own('a[href*="/status/"]')?.getAttribute('href')?.match(/\/([^/]+)\/status\//)?.[1] || '',
      views: viewCount || null,
      likes: readButtonCount('button[data-testid="like"], button[data-testid="unlike"]'),
      retweets: readButtonCount('button[data-testid="retweet"], button[data-testid="unretweet"]'),
      replies: readButtonCount('button[data-testid="reply"]'),
      bookmarks: parseGroupCount(groupLabel, ['bookmarks?', '书签', '書籤', '收藏', 'ブックマーク', '북마크']),
      createdAt,
      text: textEl?.textContent?.trim() || '',
    };
    if (dom.views !== null || !cached) storeTweetData(dom);
    return tweetDataStore.get(String(id)) || dom;
  }

  function formatCount(value) {
    if (!Number.isFinite(Number(value))) return '—';
    const n = Number(value);
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
    return Math.round(n).toLocaleString();
  }

  function computeHeat(data) {
    if (!data || data.views === null || data.views === undefined || !data.createdAt) return null;
    const created = new Date(data.createdAt).getTime();
    if (!Number.isFinite(created)) return null;
    const hours = Math.max((Date.now() - created) / 3600000, 0.1);
    const velocity = Number(data.views) / hours;
    const engagementRate = Number(data.views) > 0
      ? (Number(data.likes || 0) + Number(data.retweets || 0) + Number(data.replies || 0)) / Number(data.views)
      : 0;
    const rtRatio = data.likes > 0 ? data.retweets / data.likes : 0;
    const bmRatio = data.likes > 0 ? data.bookmarks / data.likes : 0;
    const score = Math.min(100, Math.round(
      Math.min(velocity / 50000, 1) * 40
      + Math.min(engagementRate / 0.1, 1) * 25
      + Math.min(rtRatio / 0.5, 1) * 20
      + Math.min(bmRatio / 0.3, 1) * 15,
    ));
    return { velocity, score };
  }

  function tierFor(velocity) {
    if (velocity >= Number(settings.viral || 10000)) return { icon: '🔥', label: '爆热', tier: 'viral' };
    if (velocity >= Number(settings.trending || 1000)) return { icon: '🚀', label: '上升', tier: 'trending' };
    return { icon: '🌱', label: '普通', tier: 'normal' };
  }

  function findHeaderRow(article) {
    const userName = ownNodes(article, '[data-testid="User-Name"], .x-middot-group, [data-anchor-to-hovered-child]')[0];
    if (!userName) return null;
    let node = userName.parentElement;
    let fallback = node;
    while (node && node !== article) {
      const style = getComputedStyle(node);
      if (style.display === 'flex' && style.flexDirection === 'row' && node.contains(userName)) return node;
      fallback = node;
      node = node.parentElement;
    }
    return fallback;
  }

  function buildBadge(data, article) {
    let badge = ownNodes(article, '.xee-heat-badge')[0];
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'xee-heat-badge';
      badge.setAttribute('role', 'status');
      const icon = document.createElement('span');
      icon.className = 'xee-heat-icon';
      const label = document.createElement('span');
      label.className = 'xee-heat-label';
      const score = document.createElement('span');
      score.className = 'xee-heat-score';
      badge.append(icon, label, score);
    }
    badge.dataset.style = settings.badgeStyle || 'pill-solid';
    const icon = badge.querySelector('.xee-heat-icon');
    const label = badge.querySelector('.xee-heat-label');
    const scoreEl = badge.querySelector('.xee-heat-score');
    badge.classList.remove('xee-tier-normal', 'xee-tier-trending', 'xee-tier-viral', 'xee-no-data');
    if (settings.showBookmarkCount === false) badge.classList.add('xee-hide-bookmarks');
    else badge.classList.remove('xee-hide-bookmarks');
    const heat = computeHeat(data);
    if (!heat) {
      badge.classList.add('xee-no-data');
      icon.textContent = '◌';
      label.textContent = '热度待获取';
      scoreEl.textContent = '';
      badge.title = 'X 尚未在此页面提供浏览量，获取到浏览量后会显示每小时浏览速度。';
    } else {
      const tier = tierFor(heat.velocity);
      badge.classList.add(`xee-tier-${tier.tier}`);
      icon.textContent = tier.icon;
      label.textContent = `${formatCount(heat.velocity)}/小时`;
      scoreEl.textContent = `${heat.score}分`;
      badge.title = `${tier.label} · ${formatCount(data.views)} 次浏览 · ${formatCount(heat.velocity)} 次浏览/小时 · 热度指数 ${heat.score}/100${settings.showBookmarkCount === false ? '' : ` · ${formatCount(data.bookmarks || 0)} 书签`}`;
    }
    return badge;
  }

  function findActionGroup(article) {
    return ownNodes(article, '[role="group"]')[0] || null;
  }

  function injectAiButton(article) {
    const found = ownNodes(article, '[data-xee-ai-button]')[0];
    if (found) return;
    const reply = ownNodes(article, 'button[data-testid="reply"], [data-engagement-action="reply"] button')[0];
    const group = reply?.closest('[role="group"]') || findActionGroup(article);
    if (!reply || !group || !group.contains(reply)) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'xee-ai-button';
    button.dataset.xeeAiButton = '1';
    button.setAttribute('aria-label', 'AI 生成回复候选');
    button.setAttribute('aria-expanded', 'false');
    button.title = 'AI 生成回复候选';
    button.innerHTML = '<span class="xee-ai-sparkle" aria-hidden="true">✦</span><span>AI</span>';
    let replySlot = reply;
    while (replySlot.parentElement && replySlot.parentElement !== group) replySlot = replySlot.parentElement;
    group.insertBefore(button, replySlot);
  }

  function renderArticle(article) {
    if (!(article instanceof HTMLElement) || !article.isConnected) return;
    const id = getTweetId(article);
    if (!id) return;
    const data = getTweetDataForArticle(article, id);
    const badge = buildBadge(data, article);
    const header = findHeaderRow(article);
    if (header) {
      const old = ownNodes(article, '.xee-heat-badge')[0];
      if (!old || old.parentElement !== header) {
        const caret = ownNodes(article, '[data-testid="caret"], button[data-slot="xds-menu-trigger"]')[0];
        if (caret && caret.parentElement === header) header.insertBefore(badge, caret);
        else if (header.lastElementChild) header.insertBefore(badge, header.lastElementChild);
        else header.appendChild(badge);
      }
    } else {
      // Minimal fallback for X layout experiments where the author header changed.
      const text = ownNodes(article, '[data-testid="tweetText"]')[0];
      if (text?.parentElement && badge.parentElement !== text.parentElement) text.parentElement.insertBefore(badge, text);
    }
    injectAiButton(article);
  }

  function topLevelArticles() {
    return Array.from(document.querySelectorAll('article[data-testid="tweet"], article'))
      .filter((article) => (article.getAttribute('data-testid') === 'tweet' || article.querySelector('a[href*="/status/"]'))
        && !article.parentElement?.closest('article[data-testid="tweet"], article'));
  }

  function renderAll() {
    renderQueued = false;
    for (const article of topLevelArticles()) renderArticle(article);
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(renderAll);
  }

  // --- AI generation UI ---------------------------------------------------
  function selectedTemplate() {
    const templates = Array.isArray(settings.aiPromptTemplates) ? settings.aiPromptTemplates : [];
    return templates.find((t) => t.id === settings.aiSelectedPromptId) || templates[0] || SETTINGS_DEFAULTS.aiPromptTemplates[0];
  }

  function getPostText(article) {
    const node = ownNodes(article, '[data-testid="tweetText"]')[0] || ownNodes(article, 'div[dir="auto"][lang]')[0];
    return String(node?.innerText || node?.textContent || '').trim();
  }

  function getTemplateText(template) {
    const prompt = String(template?.prompt || '为该推文生成{count}条自然评论，每条放在代码块中。');
    return prompt
      .replaceAll('{count}', String(Math.max(1, Math.min(10, Number(settings.aiReplyCount) || 5))))
      .replaceAll('{max}', String(Number(settings.maxChars) || 15));
  }

  function getTemplatePrompt(template, postText) {
    const prompt = getTemplateText(template);
    const marker = '[推文内容]';
    return prompt.includes(marker) ? prompt.split(marker).join(postText) : `${prompt}\n\n帖子内容：${postText}`;
  }

  function parseCandidates(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return [];
    if (window.__xeeGrok?.extractComments) {
      const parsed = window.__xeeGrok.extractComments(text);
      if (parsed?.length) return Array.from(new Set(parsed.map((v) => String(v).trim()).filter(Boolean))).slice(0, 10);
    }
    const blocks = [];
    const re = /```(?:[\w-]+)?\s*([\s\S]*?)```/g;
    let match;
    while ((match = re.exec(text))) {
      const candidate = match[1].trim();
      if (candidate) blocks.push(candidate);
    }
    let values = blocks;
    if (!values.length) {
      const lines = text.split(/\n+/).map((line) => line.trim())
        .map((line) => line.replace(/^\s*(?:\d+[.)、]|[-*•])\s*/, '').replace(/^['"“”「」]+|['"“”「」]+$/g, '').trim())
        .filter((line) => line.length >= 2 && line.length <= 1000);
      values = lines.length > 1 ? lines : (text.length <= 1000 ? [text] : []);
    }
    return Array.from(new Set(values.map((v) => String(v).trim()).filter(Boolean))).slice(0, 10);
  }

  async function generateCandidates(article, template) {
    const postText = getPostText(article);
    if (!postText) throw new Error('没有读取到帖子正文。');
    if (settings.aiProvider === 'x-grok') {
      if (!window.__xeeGrok?.generate) throw new Error('Grok 模块未加载，请刷新 X 页面后重试。');
      const templatePrompt = getTemplateText(template || selectedTemplate());
      const renderedPrompt = window.__xeeGrok.renderPrompt(postText, templatePrompt);
      bridgeSend('XEE_AI_TRACE', { stage: 'request', name: 'X 内置 Grok', text: renderedPrompt });
      const grokCandidates = await window.__xeeGrok.generate({
        tweetText: postText,
        promptTemplate: templatePrompt,
        temporaryChat: settings.aiTemporaryChat !== false,
      });
      const limited = Array.from(grokCandidates || []).slice(0, Math.max(1, Math.min(10, Number(settings.aiReplyCount) || 5)));
      bridgeSend('XEE_AI_TRACE', { stage: 'response', name: 'X 内置 Grok', text: limited.join('\n\n') });
      return limited;
    }
    const userPrompt = getTemplatePrompt(template, postText);
    const systemPrompt = String(settings.aiSysPrompt || SETTINGS_DEFAULTS.aiSysPrompt);
    const response = await requestBridge('XEE_AI_GENERATE', {
      payload: { sys: systemPrompt, usr: userPrompt },
    }, 60000);
    if (!response?.ok) throw new Error(response?.error || 'AI 生成失败。');
    const candidates = parseCandidates(response.text)
      .slice(0, Math.max(1, Math.min(10, Number(settings.aiReplyCount) || 5)));
    if (!candidates.length) throw new Error('AI 返回内容中没有解析到候选回复。');
    return candidates;
  }

  function closeAiPanel() {
    if (aiPanel) {
      if (aiPanel.__xeeAnchor?.isConnected) aiPanel.__xeeAnchor.setAttribute('aria-expanded', 'false');
      aiPanel.remove();
      aiPanel = null;
    }
  }

  function positionPanel(panel, anchor) {
    const rect = anchor.getBoundingClientRect();
    const width = 360;
    const maxLeft = Math.max(12, window.innerWidth - width - 12);
    const left = Math.min(maxLeft, Math.max(12, rect.right - width));
    panel.style.left = `${left}px`;
    const panelHeight = Math.min(panel.offsetHeight || 420, window.innerHeight - 24);
    let top = rect.bottom + 10;
    if (top + panelHeight > window.innerHeight - 12) top = rect.top - panelHeight - 10;
    panel.style.top = `${Math.max(12, Math.min(window.innerHeight - panelHeight - 12, top))}px`;
  }

  function showToast(message, type = 'info') {
    let toast = document.querySelector('.xee-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'xee-toast';
      document.body.appendChild(toast);
    }
    toast.dataset.kind = type;
    toast.textContent = message;
    toast.classList.add('xee-toast-visible');
    clearTimeout(toast.__xeeTimer);
    toast.__xeeTimer = setTimeout(() => toast.classList.remove('xee-toast-visible'), 2600);
  }

  function findComposer(root = document) {
    const selector = '[data-testid="tweetTextarea_0"][contenteditable="true"], div[role="textbox"][contenteditable="true"], textarea[placeholder], textarea[aria-label]';
    const candidates = Array.from(root.querySelectorAll(selector));
    return candidates.find((node) => node.getClientRects().length > 0) || null;
  }

  function findSubmitButton(root = document) {
    const selector = 'button[data-testid="tweetButtonInline"], button[data-testid="tweetButton"]';
    const candidates = Array.from(root.querySelectorAll(selector));
    return candidates.find((button) => button.getClientRects().length > 0 && !button.disabled) || null;
  }

  function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

  async function waitForComposer(timeoutMs = 9000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const composer = findComposer(document);
      if (composer) return composer;
      await wait(180);
    }
    return null;
  }

  function insertTextIntoReply(editable, text) {
    if (!editable) return false;
    editable.focus();
    if (editable instanceof HTMLTextAreaElement || editable instanceof HTMLInputElement) {
      const proto = editable instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(editable, text); else editable.value = text;
      editable.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      editable.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    try {
      const range = document.createRange();
      range.selectNodeContents(editable);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (_) {}
    try {
      const transfer = new DataTransfer();
      transfer.setData('text/plain', text);
      transfer.setData('text/html', text);
      editable.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
      return true;
    } catch (_) {}
    try {
      document.execCommand('insertText', false, text);
      editable.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      return true;
    } catch (_) { return false; }
  }

  async function fillReply(article, text) {
    const targetId = getTweetId(article);
    let editor = findComposer(article);
    if (!editor) {
      const existing = findComposer(document);
      if (existing) {
        const dialog = existing.closest('[role="dialog"]');
        const contextId = dialog?.querySelector('a[href*="/status/"]')?.getAttribute('href')?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1] || '';
        if (!targetId || !contextId || contextId !== targetId) {
          throw new Error('检测到其他已打开的回复框。为避免回复错帖，请先关闭该回复框再填入。');
        }
        editor = existing;
      } else {
        const replyButton = ownNodes(article, 'button[data-testid="reply"], [data-engagement-action="reply"] button')[0];
        if (!replyButton) throw new Error('未找到该帖子的回复按钮。');
        replyButton.click();
        editor = await waitForComposer(9000);
      }
    }
    if (!editor) throw new Error('X 回复框打开超时。');
    const ok = insertTextIntoReply(editor, text);
    if (!ok) throw new Error('无法写入 X 回复框，请手动粘贴候选内容。');
    editor.focus();
    return editor;
  }

  function renderCandidates(panel, article, candidates) {
    const list = panel.querySelector('.xee-ai-results');
    list.replaceChildren();
    candidates.forEach((candidate, index) => {
      const item = document.createElement('article');
      item.className = 'xee-ai-candidate';
      const text = document.createElement('p');
      text.className = 'xee-ai-candidate-text';
      text.textContent = candidate;
      const actions = document.createElement('div');
      actions.className = 'xee-ai-candidate-actions';
      const insert = document.createElement('button');
      insert.type = 'button';
      insert.textContent = '填入回复';
      insert.className = 'xee-button xee-button-primary';
      insert.addEventListener('click', async () => {
        insert.disabled = true;
        try {
          await fillReply(article, candidate);
          showToast(`候选 ${index + 1} 已填入回复框，请检查后发送。`, 'success');
          closeAiPanel();
        } catch (e) {
          showToast(e.message || '填入失败', 'error');
          insert.disabled = false;
        }
      });
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = '复制';
      copy.className = 'xee-button xee-button-quiet';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(candidate);
          showToast('已复制到剪贴板。', 'success');
        } catch (_) { showToast('复制失败，请手动选择文本。', 'error'); }
      });
      actions.append(insert, copy);
      item.append(text, actions);
      list.appendChild(item);
    });
  }

  function openAiPanel(article, anchor) {
    closeAiPanel();
    anchor.setAttribute('aria-expanded', 'true');
    const panel = document.createElement('section');
    panel.className = 'xee-ai-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'AI 回复候选');
    panel.innerHTML = `
      <header class="xee-ai-panel-header">
        <div><span class="xee-ai-brand-mark">✦</span><div><strong>AI 回复候选</strong><small class="xee-ai-subtitle">生成后选择填入，发布前可自行修改</small></div></div>
        <button type="button" class="xee-panel-close" aria-label="关闭">×</button>
      </header>
      <div class="xee-ai-panel-tools"><label class="xee-prompt-label">提示模板<select class="xee-prompt-select"></select></label><button type="button" class="xee-button xee-button-primary xee-regenerate">生成</button></div>
      <div class="xee-ai-status" aria-live="polite">正在准备…</div>
      <div class="xee-ai-results"></div>
      <footer class="xee-ai-panel-footer">AI 输出可能不准确。请检查内容后再发布。</footer>
    `;
    document.body.appendChild(panel);
    panel.__xeeAnchor = anchor;
    aiPanel = panel;
    const select = panel.querySelector('.xee-prompt-select');
    const templates = Array.isArray(settings.aiPromptTemplates) && settings.aiPromptTemplates.length
      ? settings.aiPromptTemplates : SETTINGS_DEFAULTS.aiPromptTemplates;
    for (const template of templates) {
      const option = document.createElement('option');
      option.value = template.id || template.name || 'custom';
      option.textContent = template.name || `模板 ${select.length + 1}`;
      option.selected = option.value === settings.aiSelectedPromptId;
      select.appendChild(option);
    }
    panel.querySelector('.xee-panel-close').addEventListener('click', closeAiPanel);
    panel.querySelector('.xee-regenerate').addEventListener('click', () => runPanelGeneration(panel, article, anchor));
    select.addEventListener('change', () => {
      const selected = templates.find((t) => (t.id || t.name || 'custom') === select.value);
      if (selected?.id) settings.aiSelectedPromptId = selected.id;
      runPanelGeneration(panel, article, anchor);
    });
    positionPanel(panel, anchor);
    runPanelGeneration(panel, article, anchor);
  }

  async function runPanelGeneration(panel, article, anchor) {
    if (!panel.isConnected) return;
    const status = panel.querySelector('.xee-ai-status');
    const list = panel.querySelector('.xee-ai-results');
    const button = panel.querySelector('.xee-regenerate');
    const templates = Array.isArray(settings.aiPromptTemplates) && settings.aiPromptTemplates.length
      ? settings.aiPromptTemplates : SETTINGS_DEFAULTS.aiPromptTemplates;
    const templateId = panel.querySelector('.xee-prompt-select')?.value || settings.aiSelectedPromptId;
    const template = templates.find((t) => (t.id || t.name || 'custom') === templateId) || templates[0];
    button.disabled = true;
    button.textContent = '生成中…';
    status.textContent = '正在生成回复候选…';
    status.dataset.kind = 'loading';
    list.replaceChildren();
    try {
      const candidates = await generateCandidates(article, template);
      if (!panel.isConnected) return;
      if (!candidates?.length) throw new Error('没有生成可用的候选回复。');
      renderCandidates(panel, article, candidates);
      status.textContent = `已生成 ${candidates.length} 条。`;
      status.dataset.kind = 'success';
    } catch (e) {
      if (!panel.isConnected) return;
      status.textContent = e?.message || '生成失败，请检查 AI 设置或登录状态。';
      status.dataset.kind = 'error';
    } finally {
      if (panel.isConnected) {
        button.disabled = false;
        button.textContent = '重新生成';
        positionPanel(panel, anchor);
      }
    }
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-xee-ai-button]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const article = button.closest('article[data-testid="tweet"], article');
    if (article) openAiPanel(article, button);
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAiPanel();
  });
  window.addEventListener('resize', () => {
    if (aiPanel?.__xeeAnchor?.isConnected) positionPanel(aiPanel, aiPanel.__xeeAnchor);
  });

  // --- AHK-inspired opt-in automation ------------------------------------
  function randomBetween(min, max) {
    const a = Math.max(0, Number(min) || 0);
    const b = Math.max(a, Number(max) || a);
    return Math.floor(a + Math.random() * (b - a + 1));
  }

  function isVisible(element) {
    if (!element?.isConnected) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
  }

  function authorHandle(article) {
    const links = ownNodes(article, '[data-testid="User-Name"] a[href], a[href*="/status/"]');
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      const statusHandle = href.match(/^\/?([^/?#]+)\/status\//)?.[1];
      if (statusHandle) return statusHandle.toLowerCase();
      if (link.closest('[data-testid="User-Name"]')) {
        const profileHandle = href.match(/^\/?([^/?#]+)\/?$/)?.[1];
        if (profileHandle && !['home', 'explore', 'search', 'i', 'settings'].includes(profileHandle.toLowerCase())) return profileHandle.toLowerCase();
      }
    }
    return '';
  }

  function isOwnPost(article) {
    const handle = authorHandle(article);
    if (!handle) return false;
    const own = String(settings.ownHandles || '').split(/[\s,;]+/).map((v) => v.replace(/^@/, '').toLowerCase()).filter(Boolean);
    return own.includes(handle);
  }

  function isChinesePost(article) {
    return /[\u3400-\u9fff]/.test(getPostText(article));
  }

  function hasDoneCache(tweetId, kind) {
    return doneCache.get(`${tweetId}:${kind}`) === true;
  }

  async function isDone(tweetId, kind) {
    const key = `${tweetId}:${kind}`;
    if (doneCache.has(key)) return doneCache.get(key);
    const result = await requestBridge('XEE_IS_DONE', { tweetId, kind }, 7000);
    const done = Boolean(result?.done);
    doneCache.set(key, done);
    return done;
  }

  async function markDone(tweetId, kind) {
    doneCache.set(`${tweetId}:${kind}`, true);
    bridgeSend('XEE_MARK_DONE', { tweetId, kind });
  }

  async function bumpDaily(kind, tweetId) {
    const result = await requestBridge('XEE_BUMP_DAILY', { kind, tweetId }, 10000);
    if (result?.daily) dailyStatus = result.daily;
    doneCache.set(`${tweetId}:${kind}`, true);
    return result;
  }

  async function clickLikeIfAvailable(article) {
    const likeButton = ownNodes(article, 'button[data-testid="like"], [data-engagement-action="like"] button')[0];
    if (!likeButton || !isVisible(likeButton)) return false;
    const testId = likeButton.getAttribute('data-testid');
    if (testId === 'unlike' || likeButton.getAttribute('aria-pressed') === 'true') return false;
    likeButton.click();
    return true;
  }

  function replyAction(article) {
    return ownNodes(article, 'button[data-testid="reply"], [data-engagement-action="reply"] button')[0] || null;
  }

  async function runAutomaticReply(article, tweetId, fullAuto = false) {
    const postText = getPostText(article);
    if (!postText) return false;
    if (settings.chineseOnly && !isChinesePost(article)) return false;
    if (isOwnPost(article)) return false;
    if (Number(dailyStatus.replyCount || 0) + Number(dailyStatus.draftCount || 0) >= Number(settings.dailyReplyLimit || 20)) {
      bridgeSend('XEE_LOG', { line: `已到每日回复上限 ${settings.dailyReplyLimit}，停止自动回复。` });
      return false;
    }
    const kind = fullAuto ? 'reply' : 'draft';
    if (await isDone(tweetId, kind)) return false;

    if (findComposer(document)) {
      bridgeSend('XEE_LOG', { line: `跳过帖子 ${tweetId}：页面已有打开的回复框，避免写入错误对话。` });
      return false;
    }
    await wait(randomBetween(settings.enterPostWaitMinMs, settings.enterPostWaitMaxMs));
    if (!article.isConnected) return false;
    const replyButton = replyAction(article);
    if (!replyButton) return false;
    replyButton.click();
    const editor = await waitForComposer(10000);
    if (!editor) throw new Error('自动回复：X 回复框打开超时。');
    const template = selectedTemplate();
    const candidates = await generateCandidates(article, template);
    if (!candidates?.length) throw new Error('自动回复：AI 没有返回候选内容。');
    insertTextIntoReply(editor, candidates[0]);
    if (!fullAuto) {
      await bumpDaily('draft', tweetId);
      bridgeSend('XEE_LOG', { line: `已为帖子 ${tweetId} 写入回复草稿（未自动发送）。` });
      return true;
    }
    await markDone(tweetId, 'draft');
    await wait(randomBetween(settings.replyDelayMinMs, settings.replyDelayMaxMs));
    const dialog = editor.closest('[role="dialog"]') || document;
    const sendButton = findSubmitButton(dialog);
    if (!sendButton || sendButton.disabled) throw new Error('自动回复：未找到可用的发送按钮，草稿已保留。');
    sendButton.click();
    await wait(1200);
    // Once the user explicitly enabled full-auto, a successful click counts as
    // an attempted submission; never retry this post automatically (no dupes).
    await bumpDaily('reply', tweetId);
    bridgeSend('XEE_LOG', { line: `已提交自动回复 ${tweetId}。` });
    return true;
  }

  async function maybeFollowTarget(article, tweetId) {
    if (!settings.autoFollow || !String(settings.followTarget || '').trim()) return false;
    if (await isDone(tweetId, 'follow')) return false;
    const targetHandles = String(settings.followTarget).split(/[\s,;]+/).map((v) => v.replace(/^@/, '').toLowerCase()).filter(Boolean);
    if (!targetHandles.includes(authorHandle(article))) return false;
    const button = ownNodes(article, 'button[data-testid="follow"]')[0];
    if (!button || !isVisible(button)) return false;
    await wait(randomBetween(settings.followIntervalMinMs, settings.followIntervalMaxMs));
    button.click();
    await markDone(tweetId, 'follow');
    bridgeSend('XEE_LOG', { line: `已关注目标用户 @${authorHandle(article)}。` });
    return true;
  }

  async function automationTick() {
    if (automationRunning || !document.body) return;
    if (!settings.autoLike && !settings.autoReplyDraft && !settings.autoReplyFull && !settings.autoFollow) return;
    automationRunning = true;
    try {
      const articles = topLevelArticles().filter(isVisible);
      for (const article of articles) {
        const tweetId = getTweetId(article);
        if (!tweetId || isOwnPost(article)) continue;
        if (settings.autoLike && !hasDoneCache(tweetId, 'like') && !autoAttempted.has(`${tweetId}:like`)) {
          autoAttempted.add(`${tweetId}:like`);
          if (Number(dailyStatus.likeCount || 0) >= Number(settings.dailyLikeLimit || 100)) {
            bridgeSend('XEE_LOG', { line: `已到每日点赞上限 ${settings.dailyLikeLimit}，停止自动点赞。` });
          } else if (!(await isDone(tweetId, 'like'))) {
            const like = ownNodes(article, 'button[data-testid="like"], [data-engagement-action="like"] button')[0];
            if (like && like.getAttribute('data-testid') !== 'unlike' && isVisible(like)) {
              await wait(randomBetween(450, 1400));
              if (await clickLikeIfAvailable(article)) {
                await bumpDaily('like', tweetId);
                bridgeSend('XEE_LOG', { line: `已点赞帖子 ${tweetId}。` });
                return;
              }
            }
          }
        }
        if ((settings.autoReplyDraft || settings.autoReplyFull)
          && !autoAttempted.has(`${tweetId}:reply`)
          && !autoAttempted.has(`${tweetId}:draft`)) {
          const mode = settings.autoReplyFull ? 'reply' : 'draft';
          autoAttempted.add(`${tweetId}:${mode}`);
          if (!(await isDone(tweetId, mode))) {
            try {
              if (await runAutomaticReply(article, tweetId, settings.autoReplyFull)) return;
            } catch (e) {
              bridgeSend('XEE_LOG', { line: e.message || String(e) });
            }
          }
        }
        if (settings.autoFollow && !(await isDone(tweetId, 'follow'))) {
          if (await maybeFollowTarget(article, tweetId)) return;
        }
      }
    } finally {
      automationRunning = false;
    }
  }

  function startAutomationLoop() {
    if (automationTimer) clearInterval(automationTimer);
    automationTimer = setInterval(automationTick, 1800);
    refreshStatus();
  }

  async function runActivePost() {
    if (automationRunning) { showToast('正在处理其他帖子，请稍候。', 'info'); return; }
    automationRunning = true;
    try {
      const active = document.activeElement?.closest?.('article[data-testid="tweet"], article');
      const article = active && isVisible(active) ? active : topLevelArticles().find(isVisible);
      if (!article) { showToast('当前页面没有可操作的帖子。', 'error'); return; }
      const id = getTweetId(article);
      if (!id) { showToast('无法识别当前帖子。', 'error'); return; }
      if (isOwnPost(article)) { showToast('已跳过自己的帖子。', 'info'); return; }
      const like = ownNodes(article, 'button[data-testid="like"], [data-engagement-action="like"] button')[0];
      if (like && like.getAttribute('data-testid') !== 'unlike' && await clickLikeIfAvailable(article)) {
        await bumpDaily('like', id);
      }
      try {
        const drafted = await runAutomaticReply(article, id, false);
        showToast(drafted ? '已处理当前帖子；回复只写入草稿，不会自动发送。' : '当前帖子已跳过或未生成草稿。', drafted ? 'success' : 'info');
      } catch (e) { showToast(e.message || '处理失败', 'error'); }
    } finally {
      automationRunning = false;
    }
  }

  function handleCommand(command) {
    if (command === 'run-active-post') runActivePost();
  }

  // --- Observer / init ----------------------------------------------------
  function startObservers() {
    const root = document.documentElement || document;
    const observer = new MutationObserver(() => scheduleRender());
    observer.observe(root, { childList: true, subtree: true });
    setInterval(scheduleRender, 2000); // fallback for virtualized / attribute-only updates
  }

  requestSettings();
  refreshStatus();
  if (document.documentElement) startObservers();
  else document.addEventListener('DOMContentLoaded', startObservers, { once: true });
})();
