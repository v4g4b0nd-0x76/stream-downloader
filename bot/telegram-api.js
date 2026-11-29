/**
 * Minimal Telegram Bot API client over fetch. No third-party dependencies.
 */

/**
 * @param {string} method
 * @param {number} [limit]
 * @returns {string}
 */
function truncate(value, limit = 4096) {
  const text = String(value || '');
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/**
 * @param {any} data
 * @param {string} method
 * @returns {any}
 */
function unwrap(data, method) {
  if (!data || data.ok !== true) {
    const description = data?.description || 'request failed';
    throw new Error(`${method}: ${description}`);
  }
  return data.result;
}

/**
 * @param {object} options
 * @param {string} options.token
 * @param {typeof fetch} [options.fetchImpl]
 * @param {string} [options.baseUrl]
 */
export function createTelegramApi({
  token,
  fetchImpl = fetch,
  baseUrl = 'https://api.telegram.org',
}) {
  const root = `${baseUrl.replace(/\/+$/, '')}/bot${token}`;

  /**
   * @param {string} method
   * @param {object} [payload]
   * @param {{ signal?: AbortSignal }} [options]
   */
  async function call(method, payload = {}, options = {}) {
    const res = await fetchImpl(`${root}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: options.signal,
    });
    const data = await res.json().catch(() => null);
    return unwrap(data, method);
  }

  /**
   * @param {string} method
   * @param {FormData} form
   * @param {{ signal?: AbortSignal }} [options]
   */
  async function callForm(method, form, options = {}) {
    const res = await fetchImpl(`${root}/${method}`, {
      method: 'POST',
      body: form,
      signal: options.signal,
    });
    const data = await res.json().catch(() => null);
    return unwrap(data, method);
  }

  /**
   * Upload a file through one of the Bot API file methods.
   *
   * @param {'sendVideo'|'sendAudio'|'sendDocument'} method
   * @param {number|string} chatId
   * @param {{ filename: string, buffer: Buffer, mime?: string }} file
   * @param {{ caption?: string, signal?: AbortSignal }} [options]
   */
  async function sendFile(method, chatId, file, options = {}) {
    const field = method === 'sendVideo'
      ? 'video'
      : method === 'sendAudio'
        ? 'audio'
        : 'document';
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (options.caption) form.append('caption', truncate(options.caption, 1024));
    if (method === 'sendVideo') form.append('supports_streaming', 'true');
    form.append(
      field,
      new Blob([file.buffer], {
        type: file.mime || 'application/octet-stream',
      }),
      file.filename,
    );
    return callForm(method, form, { signal: options.signal });
  }

  return {
    getMe: (options) => call('getMe', {}, options),

    /**
     * Populate the "/" command menu.
     * @param {Array<{command: string, description: string}>} commands
     */
    setMyCommands: (commands) => call('setMyCommands', { commands }),

    /**
     * @param {{ offset?: number, timeout?: number, signal?: AbortSignal }} [options]
     */
    async getUpdates(options = {}) {
      const url = new URL(`${root}/getUpdates`);
      url.searchParams.set('offset', String(options.offset || 0));
      url.searchParams.set('timeout', String(options.timeout ?? 25));
      url.searchParams.set('allowed_updates', JSON.stringify(['message', 'callback_query']));
      const res = await fetchImpl(url, { signal: options.signal });
      const data = await res.json().catch(() => null);
      return unwrap(data, 'getUpdates');
    },

    /**
     * @param {string} callbackQueryId
     * @param {{ text?: string, show_alert?: boolean }} [extra]
     */
    answerCallbackQuery: (callbackQueryId, extra = {}) =>
      call('answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...extra,
      }),

    /**
     * @param {number|string} chatId
     * @param {string} text
     * @param {object} [extra]
     */
    sendMessage: (chatId, text, extra = {}) =>
      call('sendMessage', {
        chat_id: chatId,
        text: truncate(text),
        ...extra,
      }),

    /**
     * @param {number|string} chatId
     * @param {number} messageId
     * @param {string} text
     * @param {object} [extra]
     */
    editMessageText: (chatId, messageId, text, extra = {}) =>
      call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: truncate(text),
        ...extra,
      }),

    /**
     * @param {number|string} chatId
     * @param {string} action
     */
    sendChatAction: (chatId, action) =>
      call('sendChatAction', { chat_id: chatId, action }),

    sendVideo: (chatId, file, options) =>
      sendFile('sendVideo', chatId, file, options),
    sendAudio: (chatId, file, options) =>
      sendFile('sendAudio', chatId, file, options),
    sendDocument: (chatId, file, options) =>
      sendFile('sendDocument', chatId, file, options),
  };
}

export default createTelegramApi;
