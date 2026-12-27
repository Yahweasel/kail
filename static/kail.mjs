/******************************************************************************
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
***************************************************************************** */
/* global Reflect, Promise, SuppressedError, Symbol, Iterator */


function __values(o) {
    var s = typeof Symbol === "function" && Symbol.iterator, m = s && o[s], i = 0;
    if (m) return m.call(o);
    if (o && typeof o.length === "number") return {
        next: function () {
            if (o && i >= o.length) o = void 0;
            return { value: o && o[i++], done: !o };
        }
    };
    throw new TypeError(s ? "Object is not iterable." : "Symbol.iterator is not defined.");
}

function __asyncValues(o) {
    if (!Symbol.asyncIterator) throw new TypeError("Symbol.asyncIterator is not defined.");
    var m = o[Symbol.asyncIterator], i;
    return m ? m.call(o) : (o = typeof __values === "function" ? __values(o) : o[Symbol.iterator](), i = {}, verb("next"), verb("throw"), verb("return"), i[Symbol.asyncIterator] = function () { return this; }, i);
    function verb(n) { i[n] = o[n] && function (v) { return new Promise(function (resolve, reject) { v = o[n](v), settle(resolve, reject, v.done, v.value); }); }; }
    function settle(resolve, reject, d, v) { Promise.resolve(v).then(function(v) { resolve({ value: v, done: d }); }, reject); }
}

typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
};

/*
 * Copyright (c) 2024 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
/**
 * Wrapper for a LocalForage instance to provide goodish locking.
 */
class LockableForage {
    constructor(
    /**
     * LocalForage backend to use for locking.
     */
    localforage) {
        this.localforage = localforage;
        this._promise = Promise.all([]);
        this._reacquisitionTime = 100;
        this._timeoutTime = 1000;
    }
    /**
     * Set the times. This will set the lock reacquisition time to `x`, and
     * the lock timeout time to `10*x`.
     * @param x  Time in milliseconds for the lock reacquisition time.
     */
    setTimes(x) {
        this.setReacquisitionTime(x);
        this.setTimeoutTime(10 * x);
    }
    /**
     * Set the lock reacquisition time.
     * @param x  Time in milliseconds.
     */
    setReacquisitionTime(x) {
        this._reacquisitionTime = x;
    }
    /**
     * Set the lock timeout time.
     * @param x  Tiem in milliseconds.
     */
    setTimeoutTime(x) {
        this._timeoutTime = x;
    }
    /**
     * Main lock implementation. Use `block` to make it block for locking.
     * Returns whether locking was successful. If the critical section ran and
     * threw, that's thrown through this.
     * @param key  Name for locking key. This does not need to be the key you edit
     *             during the critical section.
     * @param block  Block for locking.
     * @param criticalSection  Critical section to run with the lock.
     */
    async maybeLock(key, block, criticalSection) {
        const keyX = `${key}__MUTEX_x`;
        const keyY = `${key}__MUTEX_y`;
        const myLock = {
            id: Math.random().toString() + Math.random() + Math.random(),
            time: 0
        };
        function now() {
            return new Date().getTime();
        }
        function locked(lockState) {
            return (lockState &&
                lockState.id !== myLock.id &&
                lockState.time > now());
        }
        while (true) {
            const p = this._promise.catch(console.error).then(async () => {
                /* The principle is to lock both and use the ordering between the
                 * races to choose a victor. */
                myLock.time = now() + this._timeoutTime;
                // Set x then y
                let lockState = await this.localforage.getItem(keyX);
                if (locked(lockState)) {
                    if (!block)
                        return false;
                    await new Promise(res => setTimeout(res, this._reacquisitionTime));
                    return false;
                }
                await this.localforage.setItem(keyX, myLock);
                lockState =
                    await this.localforage.getItem(keyY);
                if (locked(lockState)) {
                    if (!block)
                        return false;
                    await new Promise(res => setTimeout(res, this._reacquisitionTime));
                    return false;
                }
                await this.localforage.setItem(keyY, myLock);
                /* Check if x indicates that a race happened. It's actually the
                 * winner of the *x* race that gets to continue, not the *y* race. */
                lockState = await this.localforage.getItem(keyX);
                if (!lockState || lockState.id !== myLock.id) {
                    if (!block)
                        return false;
                    await new Promise(res => {
                        setTimeout(res, (Math.random() * this._reacquisitionTime));
                    });
                    return false;
                }
                return true;
            });
            this._promise = p;
            const acquired = await p;
            if (!acquired) {
                if (!block)
                    return false;
                continue;
            }
            // Periodically reacquire to keep locked
            const reacquireInterval = setInterval(async () => {
                myLock.time = now() + this._timeoutTime;
                await this.localforage.setItem(keyX, myLock);
            }, this._reacquisitionTime);
            // Do it
            let threw = false;
            let ex = null;
            try {
                await criticalSection();
            }
            catch (tex) {
                threw = true;
                ex = tex;
            }
            // Unlock
            clearInterval(reacquireInterval);
            await this.localforage.removeItem(keyY);
            await this.localforage.removeItem(keyX);
            if (threw)
                throw ex;
            return true;
        }
    }
    /**
     * Lock on this key. Returns the result of criticalSection.
     * @param key  Key to lock on.
     * @param criticalSection  Critical section to run with the lock.
     */
    async lock(key, criticalSection) {
        let ret;
        await this.maybeLock(key, true, async () => {
            ret = await criticalSection();
        });
        return ret;
    }
    /**
     * Try to lock on this key. Returns true if locking was successful and the
     * critical section ran.
     * @param key  Key to lock on.
     * @param criticalSection  Critical section to run with the lock.
     */
    tryLock(key, criticalSection) {
        return this.maybeLock(key, false, criticalSection);
    }
}

/**
 * Create a new DOM element.
 * @param tagName  Tag name of the element to create
 * @param options  Options for element creation
 * @returns The newly created element
 */
const dce = document.createElement.bind(document);
/**
 * Get an element by its ID.
 * @param elementId  ID of the element to get
 * @returns The element with the given ID, or null if not found
 */
const gebi = document.getElementById.bind(document);

/**
 * Global event target for application-wide events.
 */
const events = new EventTarget();
const KAILEvent = typeof CustomEvent !== "undefined"
    ? CustomEvent
    : class KAILEvent extends Event {
        constructor(type, opts = {}) {
            super(type);
            this.detail = opts.detail || null;
        }
    };
/**
 * Dispatch a custom event on the global event target.
 * @param type  Type of event to dispatch
 * @param detail  Detail object to include with the event
 */
function dispatch(type, detail) {
    events.dispatchEvent(new KAILEvent(type, { detail }));
}

/*
 * NOTE: The actual SVGs in this file were generated by AI and are probably not
 * copyrightable. The following license applies to anything that is
 * copyrightable in this file, which is likely nothing.
 *
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
/**
 * Icon for chat conversations.
 */
const chat = '<svg class="chat-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9a2 2 0 0 1-2 2H4l-3 3V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2z"/></svg>';
/**
 * Icon for download actions.
 */
const download = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v8M5 7l3 3 3-3"/><rect x="2" y="11" width="12" height="3" rx="1"/></svg>';
/**
 * Icon for delete actions.
 */
const del = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4 4 14 12 14 13 4"/><line x1="2" y1="4" x2="14" y2="4"/><path d="M6 4V2h4v2"/></svg>';
/**
 * Icon for assistant messages.
 */
const assistant = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="12" height="9" rx="2"/><path d="M5 4V3a1 1 0 0 1 2 0v1M9 4V3a1 1 0 0 1 2 0v1M5.5 9h.01M10.5 9h.01"/></svg>`;
/**
 * Icon for reasoning/thinking content.
 */
const reasoning = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M6 6c0-1.1.9-2 2-2s2 .9 2 2-2 2-2 3"/><circle cx="8" cy="13" r=".5" fill="currentColor"/></svg>`;
/**
 * Icon for user messages.
 */
const user = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="5" r="3"/><path d="M2 14c0-3.31 2.69-6 6-6s6 2.69 6 6"/></svg>`;
/**
 * Icon for tool usage.
 */
const tool = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 2.5l-2 2-1.5-1.5 2-2a3 3 0 0 0-4 4L3 10a1 1 0 0 0 0 1.4l.6.6a1 1 0 0 0 1.4 0l5-5a3 3 0 0 0 4-4z"/></svg>`;
/**
 * Icon for system messages.
 */
const system = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><line x1="8" y1="5" x2="8" y2="8"/><circle cx="8" cy="11" r=".5" fill="currentColor"/></svg>`;
/**
 * Icon for edit actions.
 */
const edit = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 2l3 3-9 9H2v-3L11 2z"/></svg>';
/**
 * Icon for code/JSON actions.
 */
const code = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 6 2 8 4 10"/><polyline points="12 6 14 8 12 10"/><line x1="9" y1="4" x2="7" y2="12"/></svg>';
/**
 * Icon for truncate actions.
 */
const trunc = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4 4 14 12 14 13 4"/><line x1="2" y1="4" x2="14" y2="4"/><path d="M6 4V2h4v2"/><line x1="8" y1="8" x2="8" y2="12"/></svg>';
/**
 * Icon for loading/busy state. This is a static 3/4 arc: animate it by
 * rotating it with CSS (e.g. .loading-icon { animation: kail-spin 1s linear
 * infinite; } with @keyframes kail-spin { to { transform: rotate(360deg); }
 * }).
 */
const loading = '<svg class="loading-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2a6 6 0 1 1-6 6"/></svg>';
/**
 * Icon for toggling hidden state (eye with slash).
 */
const hidden = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 1l14 14"/><path d="M10.5 4.2a6.9 6.9 0 0 1 3.9 3.8 9 9 0 0 1-1.2 2.1"/><path d="M3.5 3.5A9 9 0 0 0 1 8a6.9 6.9 0 0 0 1.1 2"/><circle cx="8" cy="8" r="3"/><line x1="8" y1="8" x2="8" y2="8.01"/></svg>';

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
/**
 * Tool groups, to be filled in by other sources.
 */
const toolGroups = Object.create(null);
/**
 * Tools, to be filled in by other sources.
 */
const tools = Object.create(null);
/**
 * Function to register a tool group.
 * @param id  Internal ID for the group
 * @param name  Public name for the group
 */
function registerToolGroup(id, name) {
    if (toolGroups[id])
        return;
    toolGroups[id] = { name, tools: Object.create(null) };
}
/**
 * Function to register a tool (add it to the tools list).
 * @param group  The group to register the tool in
 * @param tool  Tool to register
 */
function registerTool(group, tool) {
    registerToolGroup(group, group);
    toolGroups[group].tools[tool.name] = tool;
    // Try variations of the name for the registered tool
    let tryName = tool.name;
    if (tools[tryName])
        tryName = `${group}_${tool.name}`;
    let idx = 2;
    while (tools[tryName])
        tryName = `${group}_${tool.name}_${idx++}`;
    // And register it with the chosen name
    tools[tryName] = tool;
    tool.name = tryName;
    try {
        tool.schema.function.name = tryName;
    }
    catch (_) { }
    dispatch("register-tool", {
        groupId: group, group: toolGroups[group], tool
    });
}
/**
 * Create a simple tool function for a tool handled by the server.
 * @param name  Tool name
 */
function simpleRemoteTool(name) {
    return async (conv, arg) => {
        try {
            const f = await fetch(`/tools/${name}`, {
                method: "POST",
                headers: {
                    "content-type": "application/json"
                },
                body: JSON.stringify({ conv, arg })
            });
            return await f.json();
        }
        catch (ex) {
            return `ERROR: ${ex}`;
        }
    };
}
globalThis.KAIL = globalThis.KAIL || {};
KAIL.toolGroups = toolGroups;
KAIL.tools = tools;
KAIL.registerToolGroup = registerToolGroup;
KAIL.registerTool = registerTool;
KAIL.simpleRemoteTool = simpleRemoteTool;

/*
Streaming Markdown Parser and Renderer
MIT License
Copyright 2024 Damian Tarnawski
https://github.com/thetarnav/streaming-markdown
*/

const
    DOCUMENT        =  1,
    PARAGRAPH       =  2,
    HEADING_1       =  3,
    HEADING_2       =  4,
    HEADING_3       =  5,
    HEADING_4       =  6,
    HEADING_5       =  7,
    HEADING_6       =  8,
    CODE_BLOCK      =  9,
    CODE_FENCE      = 10,
    CODE_INLINE     = 11,
    ITALIC_AST      = 12,
    ITALIC_UND      = 13,
    STRONG_AST      = 14,
    STRONG_UND      = 15,
    STRIKE          = 16,
    LINK            = 17,
    RAW_URL         = 18,
    IMAGE           = 19,
    BLOCKQUOTE      = 20,
    LINE_BREAK      = 21,
    RULE            = 22,
    LIST_UNORDERED  = 23,
    LIST_ORDERED    = 24,
    LIST_ITEM       = 25,
    CHECKBOX        = 26,
    TABLE           = 27,
    TABLE_ROW       = 28,
    TABLE_CELL      = 29,
    EQUATION_BLOCK  = 30,
    EQUATION_INLINE = 31,
    NEWLINE         = 101,
    MAYBE_URL       = 102,
    MAYBE_TASK      = 103,
    MAYBE_BR        = 104,
    MAYBE_EQ_BLOCK  = 105;

const
    HREF    = 1,
    SRC     = 2,
    LANG    = 4,
    CHECKED = 8,
    START   = 16;

/**
 * @param   {Attr} type
 * @returns {string    } */
function attr_to_html_attr(type) {
    switch (type) {
    case HREF:    return "href"
    case SRC :    return "src"
    case LANG:    return "class"
    case CHECKED: return "checked"
    case START:   return "start"
    }
}

/**
 * @param   {number} level
 * @returns {Token } */
const level_to_heading = (level) => {
    switch (level) {
    case 1:  return HEADING_1
    case 2:  return HEADING_2
    case 3:  return HEADING_3
    case 4:  return HEADING_4
    case 5:  return HEADING_5
    default: return HEADING_6
    }
};
const heading_from_level = level_to_heading;

/**
 * @typedef  {object      } Parser
 * @property {Any_Renderer} renderer        - {@link Renderer} interface
 * @property {string      } text            - Text to be added to the last token in the next flush
 * @property {string      } pending         - Characters for identifying tokens
 * @property {Uint32Array } tokens          - Current token and it's parents (a slice of a tree)
 * @property {number      } len             - Number of tokens in types without root
 * @property {number      } token           - Last token in the tree
 * @property {Uint8Array  } spaces
 * @property {string      } indent
 * @property {number      } indent_len
 * @property {number      } fence_end       - For {@link Token.Code_Fence} parsing
 * @property {number      } fence_start
 * @property {number      } blockquote_idx  - For Blockquote parsing
 * @property {string      } hr_char         - For horizontal rule parsing
 * @property {number      } hr_chars        - For horizontal rule parsing
 * @property {number      } table_state
 */

const TOKEN_ARRAY_CAP = 24;

/**
 * Makes a new Parser object.
 * @param   {Any_Renderer} renderer
 * @returns {Parser      } */
function parser(renderer) {
    const tokens = new Uint32Array(TOKEN_ARRAY_CAP);
    tokens[0] = DOCUMENT;
    return {
        renderer   : renderer,
        text       : "",
        pending    : "",
        tokens     : tokens,
        len        : 0,
        token      : DOCUMENT,
        fence_end: 0,
        blockquote_idx: 0,
        hr_char    : '',
        hr_chars   : 0,
        fence_start: 0,
        spaces     : new Uint8Array(TOKEN_ARRAY_CAP),
        indent     : "",
        indent_len : 0,
        table_state: 0,
    }
}

/**
 * Finish rendering the markdown - flushes any remaining text.
 * @param   {Parser} p
 * @returns {void  } */
function parser_end(p) {
    if (p.pending.length > 0) {
        parser_write(p, "\n");
    }
}

/**
 * @param   {Parser} p
 * @returns {void  } */
function add_text(p) {
    if (p.text.length === 0) return
    console.assert(p.len > 0, "Never adding text to root");
    p.renderer.add_text(p.renderer.data, p.text);
    p.text = "";
}

/**
 * @param   {Parser} p
 * @returns {void  } */
function end_token(p) {
    console.assert(p.len > 0, "No nodes to end");
    p.len -= 1;
    p.token = /** @type {Token} */ (p.tokens[p.len]);
    p.renderer.end_token(p.renderer.data);
}

/**
 * @param   {Parser} p
 * @param   {Token } token
 * @returns {void  } */
function add_token(p, token) {
    /*
     If a list doesn't start with a list item
     it means that there was a newline after the list:

     1. foo
     2. bar
     <empty line>
     <not_a_list_item> <- new token
    */
    if ((p.tokens[p.len] === LIST_ORDERED || p.tokens[p.len] === LIST_UNORDERED) &&
        token !== LIST_ITEM
    ) {
        end_token(p);
    }

    p.len += 1;
    p.tokens[p.len] = token;
    p.token = token;
    p.renderer.add_token(p.renderer.data, token);
}

/**
 * @param   {Parser} p
 * @param   {number} token
 * @param   {number} start_idx
 * @returns {number} */
function idx_of_token(p, token, start_idx) {
    while (start_idx <= p.len) {
        if (p.tokens[start_idx] === token) {
            return start_idx
        }
        start_idx += 1;
    }
    return -1
}

/**
 * End tokens until the parser has the given length.
 * @param   {Parser} p
 * @param   {number} len
 * @returns {void  } */
function end_tokens_to_len(p, len) {

    // TODO: specific token state should be reset only when the token ends
    p.fence_start = 0;

    while (p.len > len) {
        end_token(p);
    }
}

/**
 * @param   {Parser} p
 * @param   {number} indent
 * @returns {number} */
function end_tokens_to_indent(p, indent) {

    let idx = 0;
    for (let i = 0; i <= p.len; i += 1) {
        indent -= p.spaces[i];
        if (indent < 0) {
            break   
        }
        switch (p.tokens[i]) {
        case CODE_BLOCK:
        case CODE_FENCE:
        case BLOCKQUOTE:
        case LIST_ITEM:
            idx = i;
            break
        }
    }

    while (p.len > idx) {end_token(p);}
    
    return indent
}

/**
 * @param   {Parser } p
 * @param   {Token  } list_token
 * @returns {boolean} added a new list */
function continue_or_add_list(p, list_token) {
    /* will create a new list inside the last item
       if the amount of spaces is greater than the last one (with prefix)
       1. foo
          - bar      <- new nested ul
             - baz   <- new nested ul
          12. qux    <- cannot be nested in "baz" or "bar",
                        so it's a new list in "foo"
    */
    let list_idx = -1;
    let item_idx = -1;

    for (let i = p.blockquote_idx+1; i <= p.len; i += 1) {
        if (p.tokens[i] === LIST_ITEM) {
            if (p.indent_len < p.spaces[i]) {
                item_idx = -1;
                break
            }
            item_idx = i;
        } else if (p.tokens[i] === list_token) {
            list_idx = i;
        }
    }

    if (item_idx === -1) {
        if (list_idx === -1) {
            end_tokens_to_len(p, p.blockquote_idx);
            add_token(p, list_token);
            return true
        }
        end_tokens_to_len(p, list_idx);
        return false
    }
    end_tokens_to_len(p, item_idx);
    add_token(p, list_token);
    return true
}

/**
 * Create a new list
 * or continue the last one
 * @param   {Parser } p
 * @param   {number } prefix_length
 * @returns {void   } */
function add_list_item(p, prefix_length) {
    add_token(p, LIST_ITEM);
    p.spaces[p.len] = p.indent_len + prefix_length;
    clear_root_pending(p);
    p.token = MAYBE_TASK;
}

/**
 * @param   {Parser} p
 * @returns {void  } */
function clear_root_pending(p) {
    p.indent = "";
    p.indent_len = 0;
    p.pending = "";
}

/**
 * @param   {number} charcode
 * @returns {boolean} */
function is_digit(charcode) {
    switch (charcode) {
    case 48: case 49: case 50: case 51: case 52:
    case 53: case 54: case 55: case 56: case 57:
        return true
    default:
        return false
    }
}

/**
 * @param   {number} charcode
 * @returns {boolean} */
function is_delimeter(charcode) {
    switch (charcode) {
    //   " "      ":"      ";"      ")"      ","      "!"      "."      "?"      "]"      "\n"
    case 32: case 58: case 59: case 41: case 44: case 33: case 46: case 63: case 93: case 10: 
        return true
    default:
        return false
    }
}

/**
 * @param   {number} charcode
 * @returns {boolean} */
function is_delimeter_or_number(charcode) {
    return is_digit(charcode) || is_delimeter(charcode)
}

/**
 * Parse and render another chunk of markdown.
 * @param   {Parser} p
 * @param   {string} chunk
 * @returns {void  } */
function parser_write(p, chunk) {
    for (const char of chunk) {

        /*
         Handle newlines
        */
        if (p.token === NEWLINE) {
            switch (char) {
            case ' ':
                p.indent_len += 1;
                continue
            case '\t':
                p.indent_len += 4;
                continue
            }
            
            let indent = end_tokens_to_indent(p, p.indent_len);
            
            p.indent_len = 0;
            p.token = p.tokens[p.len];

            if (indent > 0) {
                parser_write(p, " ".repeat(indent));
            }
        }

        const pending_with_char = p.pending + char;

        /*
        Token specific checks
        */
        switch (p.token) {
        case LINE_BREAK:
        case DOCUMENT:
        case BLOCKQUOTE:
        case LIST_ORDERED:
        case LIST_UNORDERED:
            console.assert(p.text.length === 0, "Root should not have any text");

            switch (p.pending[0]) {
            case undefined:
                p.pending = char;
                continue
            case ' ':
                console.assert(p.pending.length === 1);
                p.pending = char;
                p.indent += ' ';
                p.indent_len += 1;
                continue
            case '\t':
                console.assert(p.pending.length === 1);
                p.pending = char;
                p.indent += '\t';
                p.indent_len += 4;
                continue
            case '\n':
                console.assert(p.pending.length === 1);
                /*
                 Lists can have an empty line in between items:
                 1. foo
                 <empty>
                 2. bar
                */
                if (p.tokens[p.len] === LIST_ITEM && p.token === LINE_BREAK) {
                    end_token(p);
                    clear_root_pending(p);
                    p.pending = char;
                    continue
                }
                /*
                 Exit out of tokens
                 And ignore newlines in root
                */
                end_tokens_to_len(p, p.blockquote_idx);
                clear_root_pending(p);
                p.blockquote_idx = 0;
                p.fence_start = 0;
                p.pending = char;
                continue
            /* Heading */
            case '#':
                switch (char) {
                case '#':
                    if (p.pending.length < 6) {
                        p.pending = pending_with_char;
                        continue
                    }
                    break // fail
                case ' ':
                    end_tokens_to_indent(p, p.indent_len);
                    add_token(p, heading_from_level(p.pending.length));
                    clear_root_pending(p);
                    continue
                }
                break // fail
            /* Blockquote */
            case '>': {
                const next_blockquote_idx = idx_of_token(p, BLOCKQUOTE, p.blockquote_idx+1);

                /*
                Only when there is no blockquote to the right of blockquote_idx
                a new blockquote can be created
                */
                if (next_blockquote_idx === -1) {
                    end_tokens_to_len(p, p.blockquote_idx);
                    p.blockquote_idx += 1;
                    p.fence_start = 0;
                    add_token(p, BLOCKQUOTE);
                } else {
                    p.blockquote_idx = next_blockquote_idx;
                }

                clear_root_pending(p);
                p.pending = char;
                continue
            }
            /* Horizontal Rule
               "-- - --- - --"
            */
            case '-':
            case '*':
            case '_':
                if (p.hr_chars === 0) {
                    console.assert(p.pending.length === 1, "Pending should be one character");
                    p.hr_chars = 1;
                    p.hr_char = p.pending;
                }

                if (p.hr_chars > 0) {
                    switch (char) {
                    case p.hr_char:
                        p.hr_chars += 1;
                        p.pending = pending_with_char;
                        continue
                    case ' ':
                        p.pending = pending_with_char;
                        continue
                    case '\n':
                        if (p.hr_chars < 3) break
                        end_tokens_to_indent(p, p.indent_len);
                        p.renderer.add_token(p.renderer.data, RULE);
                        p.renderer.end_token(p.renderer.data);
                        clear_root_pending(p);
                        p.hr_chars = 0;
                        continue
                    }

                    p.hr_chars = 0;
                }

                /* Unordered list
                /  * foo
                /  * *bar*
                /  * **baz**
                /*/
                if ('_' !== p.pending[0] &&
                    ' ' === p.pending[1]
                ) {
                    continue_or_add_list(p, LIST_UNORDERED);
                    add_list_item(p, 2);
                    parser_write(p, pending_with_char.slice(2));
                    continue
                }

                break // fail
            /* Code Fence */
            case '`':
                /*  ``?
                      ^
                */
                if (p.pending.length < 3) {
                    if ('`' === char) {
                        p.pending = pending_with_char;
                        p.fence_start = pending_with_char.length;
                        continue
                    }
                    p.fence_start = 0;
                    break // fail
                }

                switch (char) {
                case '`':
                    /*  ````?
                           ^
                    */
                    if (p.pending.length === p.fence_start) {
                        p.pending = pending_with_char;
                        p.fence_start = pending_with_char.length;
                    }
                    /*  ```code`
                               ^
                    */
                    else {
                        add_token(p, PARAGRAPH);
                        clear_root_pending(p);
                        p.fence_start = 0;
                        parser_write(p, pending_with_char);
                    }
                    continue
                case '\n': {
                    /*  ```lang\n
                                ^
                    */
                    end_tokens_to_indent(p, p.indent_len);
        
                    add_token(p, CODE_FENCE);
                    if (p.pending.length > p.fence_start) {
                        p.renderer.set_attr(p.renderer.data, LANG, p.pending.slice(p.fence_start));
                    }
                    clear_root_pending(p);
                    p.token = NEWLINE;
                    continue
                }
                default:
                    /*  ```lang\n
                            ^
                    */
                    p.pending = pending_with_char;
                    continue
                }
            /*
            List Unordered for '+'
            The other list types are handled with HORIZONTAL_RULE
            */
            case '+':
                if (' ' !== char) break // fail

                continue_or_add_list(p, LIST_UNORDERED);
                add_list_item(p, 2);
                continue
            /* List Ordered */
            case '0': case '1': case '2': case '3': case '4':
            case '5': case '6': case '7': case '8': case '9':
                /*
                12. foo
                   ^
                */
                if ('.' === p.pending[p.pending.length-1]) {
                    if (' ' !== char) break // fail

                    if (continue_or_add_list(p, LIST_ORDERED) && p.pending !== "1.") {
                        p.renderer.set_attr(p.renderer.data, START, p.pending.slice(0, -1));
                    }
                    add_list_item(p, p.pending.length+1);
                    continue
                } else {
                    const char_code = char.charCodeAt(0);
                    if (46 === char_code || // '.'
                        is_digit(char_code) // 0-9
                    ) {
                        p.pending = pending_with_char;
                        continue
                    }
                }
                break // fail
            /* Table */
            case '|':
                end_tokens_to_len(p, p.blockquote_idx);

                add_token(p, TABLE);
                add_token(p, TABLE_ROW);

                p.pending = "";
                parser_write(p, char);

                continue
            }

            let to_write = pending_with_char;

            /* Add a line break and continue in previous token */
            if (p.token === LINE_BREAK) {
                p.token = p.tokens[p.len];
                p.renderer.add_token(p.renderer.data, LINE_BREAK);
                p.renderer.end_token(p.renderer.data);
            }
            /* Code Block */
            else if (p.indent_len >= 4) {
                /*
                Case where there are additional spaces
                after the indent that makes the code block
                _________________________
                       code
                ^^^^----indent
                    ^^^-part of code
                _________________________
                 \t   code
                ^^-----indent
                   ^^^-part of code
                */
                let code_start = 0;
                for (; code_start < 4; code_start += 1) {
                    if (p.indent[code_start] === '\t') {
                        code_start = code_start+1;
                        break
                    }
                }
                to_write = p.indent.slice(code_start) + pending_with_char;
                add_token(p, CODE_BLOCK);
            }
            /* Paragraph */
            else {
                add_token(p, PARAGRAPH);
            }

            clear_root_pending(p);
            parser_write(p, to_write);
            continue
        case TABLE:
            if (p.table_state === 1) {
                switch (char) {
                case '-':
                case ' ':
                case '|':
                case ':':
                    p.pending = pending_with_char;
                    continue
                case '\n':
                    p.table_state = 2;
                    p.pending = "";
                    continue
                default:
                    end_token(p);
                    p.table_state = 0;
                    break
                }
            } else {
                switch (p.pending) {
                case "|":
                    add_token(p, TABLE_ROW);
                    p.pending = "";
                    parser_write(p, char);
                    continue
                case "\n":
                    end_token(p);
                    p.pending = "";
                    p.table_state = 0;
                    parser_write(p, char);
                    continue
                }
            }
            break
        case TABLE_ROW:
            switch (p.pending) {
            case "":
                break
            case "|":
                add_token(p, TABLE_CELL);
                end_token(p);
                p.pending = "";
                parser_write(p, char);
                continue
            case "\n":
                end_token(p);
                p.table_state = Math.min(p.table_state+1, 2);
                p.pending = "";
                parser_write(p, char);
                continue
            default:
                add_token(p, TABLE_CELL);
                parser_write(p, char);
                continue
            }
            break
        case TABLE_CELL:
            if (p.pending === "|") {
                add_text(p);
                end_token(p);
                p.pending = "";
                parser_write(p, char);
                continue
            }
            break
        case CODE_BLOCK:
            switch (pending_with_char) {
            case "\n    ":
            case "\n   \t":
            case "\n  \t":
            case "\n \t":
            case "\n\t":
                p.text += "\n";
                p.pending = "";
                continue
            case "\n":
            case "\n ":
            case "\n  ":
            case "\n   ":
                p.pending = pending_with_char;
                continue
            default:
                if (p.pending.length !== 0) {
                    add_text(p);
                    end_token(p);
                    p.pending = char;
                } else {
                    p.text += char;
                }
                continue
            }
        case CODE_FENCE:
            switch (char) {
            case '`':
                /*  ```\n<code>\n``??
                |                 ^
                */
                p.pending = pending_with_char;
                continue
            case '\n':
                /*  ```\n<code>\n```\n
                |                    ^
                */
                if (pending_with_char.length === p.fence_start + p.fence_end + 1) {
                    add_text(p);
                    end_token(p);
                    p.pending = "";
                    p.fence_start = 0;
                    p.fence_end = 0;
                    p.token = NEWLINE;
                    continue
                }
                p.token = NEWLINE;
                break
            case ' ':
                /*  ```\n<code>\n ??
                |                ^  (space after newline is allowed)
                */
                if (p.pending[0] === '\n') {
                    p.pending = pending_with_char;
                    p.fence_end += 1;
                    continue
                }
                break
            }
            // any other char
            p.text   += p.pending;
            p.pending = char;
            p.fence_end = 1;
            continue
        case CODE_INLINE:
            switch (char) {
            case '`':
                if (pending_with_char.length ===
                    p.fence_start + Number(p.pending[0] === ' ') // 0 or 1 for space
                ) {
                    add_text(p);
                    end_token(p);
                    p.pending = "";
                    p.fence_start = 0;
                } else {
                    p.pending = pending_with_char;
                }
                continue
            case '\n':
                p.text += p.pending;
                p.pending = "";
                p.token = LINE_BREAK;
                p.blockquote_idx = 0;
                add_text(p);
                continue
            /* Trim space before ` */
            case ' ':
                p.text += p.pending;
                p.pending = char;
                continue
            default:
                p.text += pending_with_char;
                p.pending = "";
                continue
            }
        /* Checkboxes */
        case MAYBE_TASK:
            switch (p.pending.length) {
            case 0:
                if ('[' !== char) break // fail
                p.pending = pending_with_char;
                continue
            case 1:
                if (' ' !== char && 'x' !== char) break // fail
                p.pending = pending_with_char;
                continue
            case 2:
                if (']' !== char) break // fail
                p.pending = pending_with_char;
                continue
            case 3:
                if (' ' !== char) break // fail
                p.renderer.add_token(p.renderer.data, CHECKBOX);
                if ('x' === p.pending[1]) {
                    p.renderer.set_attr(p.renderer.data, CHECKED, "");
                }
                p.renderer.end_token(p.renderer.data);
                p.pending = " ";
                continue
            }

            p.token = p.tokens[p.len];
            p.pending = "";
            parser_write(p, pending_with_char);
            continue
        case STRONG_AST:
        case STRONG_UND: {
            /** @type {string} */ let symbol = '*';
            /** @type {Token } */ let italic = ITALIC_AST;
            if (p.token === STRONG_UND) {
                symbol = '_';
                italic = ITALIC_UND;
            }

            if (symbol === p.pending) {
                add_text(p);
                /* **Bold**
                          ^
                */
                if (symbol === char) {
                    end_token(p);
                    p.pending = "";
                    continue
                }
                /* **Bold*Bold->Em*
                          ^
                */
                add_token(p, italic);
                p.pending = char;
                continue
            }

            break
        }
        case ITALIC_AST:
        case ITALIC_UND: {
            /** @type {string} */ let symbol = '*';
            /** @type {Token } */ let strong = STRONG_AST;
            if (p.token === ITALIC_UND) {
                symbol = '_';
                strong = STRONG_UND;
            }

            switch (p.pending) {
            case symbol:
                if (symbol === char) {
                    /* Decide between ***bold>em**em* and **bold*bold>em***
                                                 ^                       ^
                       With the help of the next character
                    */
                    if (p.tokens[p.len-1] === strong) {
                        p.pending = pending_with_char;
                    }
                    /* *em**bold
                           ^
                    */
                    else {
                        add_text(p);
                        add_token(p, strong);
                        p.pending = "";
                    }
                }
                /* *em*foo
                       ^
                */
                else {
                    add_text(p);
                    end_token(p);
                    p.pending = char;
                }
                continue
            case symbol+symbol:
                const italic = p.token;
                add_text(p);
                end_token(p);
                end_token(p);
                /* ***bold>em**em* or **bold*bold>em***
                               ^                      ^
                */
                if (symbol !== char) {
                    add_token(p, italic);
                    p.pending = char;
                } else {
                    p.pending = "";
                }
                continue
            }
            break
        }
        case STRIKE:
            if ("~~" === pending_with_char) {
                add_text(p);
                end_token(p);
                p.pending = "";
                continue
            }
            break
        case MAYBE_EQ_BLOCK:
            /*
             \[?  or  $$?
               ^        ^
            */
            if (char === '\n') {
                add_text(p);
                add_token(p, EQUATION_BLOCK);
                p.pending = "";
            } else {
                p.token = p.tokens[p.len];
                if (p.pending[0] === '\\') {
                    p.text += '[';
                } else {
                    p.text += '$$';
                }
                p.pending = "";
                parser_write(p, char);
            }
            continue
        case EQUATION_BLOCK:
            if ("\\]" === pending_with_char || "$$" === pending_with_char) {
                add_text(p);
                end_token(p);
                p.pending = "";
                continue
            }
            break
        case EQUATION_INLINE:
            if ("\\)" === pending_with_char || "$" === p.pending[0]) {
                add_text(p);
                end_token(p);

                if(char === ')'){
                    p.pending = "";
                } else {
                    p.pending = char;
                }
                continue
            }
            break
        /* Raw URLs */
        case MAYBE_URL:
            if ("http://"  === pending_with_char ||
                "https://" === pending_with_char
            ) {
                add_text(p);
                add_token(p, RAW_URL);
                p.pending = pending_with_char;
                p.text    = pending_with_char;
            }
            else
            if ("http:/" [p.pending.length] === char ||
                "https:/"[p.pending.length] === char
            ) {
                p.pending = pending_with_char;
            }
            else {
                p.token = p.tokens[p.len];
                parser_write(p, char);
            }
            continue
        case LINK:
        case IMAGE:
            if ("]" === p.pending) {
                /*
                [Link](url)
                     ^
                */
                add_text(p);
                if ('(' === char) {
                    p.pending = pending_with_char;
                } else {
                    end_token(p);
                    p.pending = char;
                }
                continue
            }
            if (']' === p.pending[0] &&
                '(' === p.pending[1]
            ) {
                /*
                [Link](url)
                          ^
                */
                if (')' === char) {
                    const type = p.token === LINK ? HREF : SRC;
                    const url = p.pending.slice(2);
                    p.renderer.set_attr(p.renderer.data, type, url);
                    end_token(p);
                    p.pending = "";
                } else {
                    p.pending += char;
                }
                continue
            }
            break
        case RAW_URL:
            /* http://example.com?
                                 ^
            */
            if (' ' === char ||
                '\n'=== char ||
                '\\'=== char
            ) {
                p.renderer.set_attr(p.renderer.data, HREF, p.pending);
                add_text(p);
                end_token(p);
                p.pending = char;
            } else {
                p.text   += char;
                p.pending = pending_with_char;
            }
            continue
        case MAYBE_BR:
            if (pending_with_char.startsWith("<br")) {
                if (/* "<br" */
                    pending_with_char.length === 3 ||
                    /* "<br " */
                    char === ' ' ||
                    /* "<br/" | "<br /" */
                    char === '/' && (pending_with_char.length === 4 ||
                                     p.pending[p.pending.length-1] === ' ')
                ) {
                    p.pending = pending_with_char;
                    continue
                }

                /* "<br>" | "<br/>" */
                if (char === '>') {
                    add_text(p);
                    p.token = p.tokens[p.len];
                    p.renderer.add_token(p.renderer.data, LINE_BREAK);
                    p.renderer.end_token(p.renderer.data);
                    p.pending = "";
                    continue
                }
            }
            // Fail
            p.token = p.tokens[p.len];
            p.text += '<';
            p.pending = p.pending.slice(1);
            parser_write(p, char);
            continue
        }

        /*
        Common checks
        */
        switch (p.pending[0]) {
        /* Escape character */
        case '\\':
            if (p.token === IMAGE ||
                p.token === EQUATION_BLOCK ||
                p.token === EQUATION_INLINE)
                break

            switch (char) {
            case '(':
                add_text(p);
                add_token(p, EQUATION_INLINE);
                p.pending = "";
                continue
            case '[':
                p.token = MAYBE_EQ_BLOCK;
                p.pending = pending_with_char;
                continue
            case '\n':
                // Escaped newline has the same affect as unescaped one
                p.pending = char;
                continue
            default:
                let charcode = char.charCodeAt(0);
                p.pending = "";
                p.text += is_digit(charcode)                 || // 0-9
                          (charcode >= 65 && charcode <= 90) || // A-Z
                          (charcode >= 97 && charcode <= 122)   // a-z
                            ? pending_with_char
                            : char;
                continue
            }
        /* Newline */
        case '\n':
            switch (p.token) {
            case IMAGE:
            case EQUATION_BLOCK:
            case EQUATION_INLINE:
                break
            case HEADING_1:
            case HEADING_2:
            case HEADING_3:
            case HEADING_4:
            case HEADING_5:
            case HEADING_6:
                add_text(p);
                end_tokens_to_len(p, p.blockquote_idx);
                p.blockquote_idx = 0;
                p.pending = char;
                continue
            default:
                add_text(p);
                p.pending = char;
                p.token = LINE_BREAK;
                p.blockquote_idx = 0;
                continue
            }
            break
        /* <br> */
        case '<':
            if (p.token !== IMAGE &&
                p.token !== EQUATION_BLOCK &&
                p.token !== EQUATION_INLINE
            ) {
                add_text(p);
                p.pending = pending_with_char;
                p.token = MAYBE_BR;
                continue
            }
            break
        /* `Code Inline` */
        case '`':
            if (p.token === IMAGE) break

            if ('`' === char) {
                p.fence_start += 1;
                p.pending = pending_with_char;
            } else {
                p.fence_start += 1; // started at 0, and first wasn't counted
                add_text(p);
                add_token(p, CODE_INLINE);
                p.text = ' ' === char || '\n' === char ? "" : char; // trim leading space
                p.pending = "";
            }
            continue
        case '_':
        case '*': {
            if (p.token === IMAGE ||
                p.token === EQUATION_BLOCK ||
                p.token === EQUATION_INLINE ||
                p.token === STRONG_AST)
             break

            /** @type {Token} */ let italic = ITALIC_AST;
            /** @type {Token} */ let strong = STRONG_AST;
            const symbol = p.pending[0];
            if ('_' === symbol) {
                italic = ITALIC_UND;
                strong = STRONG_UND;
            }

            if (p.pending.length === 1) {
                /* **Strong**
                    ^
                */
                if (symbol === char) {
                    p.pending = pending_with_char;
                    continue
                }
                /* *Em*
                    ^
                */
                if (' ' !== char && '\n' !== char) {
                    add_text(p);
                    add_token(p, italic);
                    p.pending = char;
                    continue
                }
            } else {
                /* ***Strong->Em***
                     ^
                */
                if (symbol === char) {
                    add_text(p);
                    add_token(p, strong);
                    add_token(p, italic);
                    p.pending = "";
                    continue
                }
                /* **Strong**
                     ^
                */
                if (' ' !== char && '\n' !== char) {
                    add_text(p);
                    add_token(p, strong);
                    p.pending = char;
                    continue
                }
            }

            break
        }
        case '~':
            if (p.token !== IMAGE &&
                p.token !== STRIKE
            ) {
                if ("~" === p.pending) {
                    /* ~~Strike~~
                        ^
                    */
                    if ('~' === char) {
                        p.pending = pending_with_char;
                        continue
                    }
                } else {
                    /* ~~Strike~~
                    |    ^
                    */
                    if (' ' !== char && '\n' !== char) {
                        add_text(p);
                        add_token(p, STRIKE);
                        p.pending = char;
                        continue
                    }
                }
            }
            break
        /* $eq$ | $$eq$$ */
        case '$':
            if (p.token !== IMAGE &&
                p.token !== STRIKE &&
                "$" === p.pending
            ) {
                /* $$EQUATION_BLOCK$$
                    ^
                */
                if ('$' === char) {
                    p.token = MAYBE_EQ_BLOCK;
                    p.pending = pending_with_char;
                    continue
                }
                /* $123
                    ^
                */
                else if (is_delimeter_or_number(char.charCodeAt(0))) {
                    break
                }
                /* $EQUATION_INLINE$
                    ^
                */
                else {
                    add_text(p);
                    add_token(p, EQUATION_INLINE);
                    p.pending = char;
                    continue
                }
            }
            break
        /* [Image](url) */
        case '[':
            if (p.token !== IMAGE &&
                p.token !== LINK &&
                p.token !== EQUATION_BLOCK &&
                p.token !== EQUATION_INLINE &&
                ']' !== char
            ) {
                add_text(p);
                add_token(p, LINK);
                p.pending = char;
                continue
            }
            break
        /* ![Image](url) */
        case '!':
            if (!(p.token === IMAGE) &&
                '[' === char
            ) {
                add_text(p);
                add_token(p, IMAGE);
                p.pending = "";
                continue
            }
            break
        /* Trim spaces */
        case ' ':
            if (p.pending.length === 1 && ' ' === char) {
                continue
            }
            break
        }

        /* foo http://...
        |      ^
        */
        if (p.token !== IMAGE &&
            p.token !== LINK &&
            p.token !== EQUATION_BLOCK &&
            p.token !== EQUATION_INLINE &&
            'h' === char &&
           (" " === p.pending ||
            ""  === p.pending)
        ) {
            p.text   += p.pending;
            p.pending = char;

            p.token = MAYBE_URL;
            continue
        }

        /*
        No check hit
        */
        p.text += p.pending;
        p.pending = char;
    }

    add_text(p);
}


/**
 * @template T
 * @callback Renderer_Add_Token
 * @param   {T    } data
 * @param   {Token} type
 * @returns {void } */

/**
 * @template T
 * @callback Renderer_End_Token
 * @param   {T    } data
 * @returns {void } */

/**
 * @template T
 * @callback Renderer_Add_Text
 * @param   {T     } data
 * @param   {string} text
 * @returns {void  } */

/**
 * @template T
 * @callback Renderer_Set_Attr
 * @param   {T     } data
 * @param   {Attr  } type
 * @param   {string} value
 * @returns {void  } */

/**
 * The renderer interface.
 * @template T
 * @typedef  {object               } Renderer
 * @property {T                    } data      User data object. Available as first param in callbacks.
 * @property {Renderer_Add_Token<T>} add_token When the tokens starts.
 * @property {Renderer_End_Token<T>} end_token When the token ends.
 * @property {Renderer_Add_Text <T>} add_text  To append text to current token. Can be called multiple times or none.
 * @property {Renderer_Set_Attr <T>} set_attr  Set additional attributes of current token eg. the link url.
 */

/** @typedef {Renderer<any>} Any_Renderer */


/**
 * @typedef  {object} Default_Renderer_Data
 * @property {HTMLElement[]} nodes
 * @property {number       } index
 *
 * @typedef {Renderer          <Default_Renderer_Data>} Default_Renderer
 * @typedef {Renderer_Add_Token<Default_Renderer_Data>} Default_Renderer_Add_Token
 * @typedef {Renderer_End_Token<Default_Renderer_Data>} Default_Renderer_End_Token
 * @typedef {Renderer_Add_Text <Default_Renderer_Data>} Default_Renderer_Add_Text
 * @typedef {Renderer_Set_Attr <Default_Renderer_Data>} Default_Renderer_Set_Attr
 */

/**
 * @param   {HTMLElement     } root
 * @returns {Default_Renderer} */
function default_renderer(root) {
    return {
        add_token: default_add_token,
        end_token: default_end_token,
        add_text:  default_add_text,
        set_attr:  default_set_attr,
        data    : {
            nodes: /**@type {*}*/([root,,,,,]),
            index: 0,
        },
    }
}

/** @type {Default_Renderer_Add_Token} */
function default_add_token(data, type) {

    /**@type {Element}*/ let parent = data.nodes[data.index];

    /**@type {HTMLElement}*/ let slot;

    switch (type) {
    case DOCUMENT: return // document is provided
    case BLOCKQUOTE:    slot = document.createElement("blockquote");break
    case PARAGRAPH:     slot = document.createElement("p")         ;break
    case LINE_BREAK:    slot = document.createElement("br")        ;break
    case RULE:          slot = document.createElement("hr")        ;break
    case HEADING_1:     slot = document.createElement("h1")        ;break
    case HEADING_2:     slot = document.createElement("h2")        ;break
    case HEADING_3:     slot = document.createElement("h3")        ;break
    case HEADING_4:     slot = document.createElement("h4")        ;break
    case HEADING_5:     slot = document.createElement("h5")        ;break
    case HEADING_6:     slot = document.createElement("h6")        ;break
    case ITALIC_AST:
    case ITALIC_UND:    slot = document.createElement("em")        ;break
    case STRONG_AST:
    case STRONG_UND:    slot = document.createElement("strong")    ;break
    case STRIKE:        slot = document.createElement("s")         ;break
    case CODE_INLINE:   slot = document.createElement("code")      ;break
    case RAW_URL:
    case LINK:          slot = document.createElement("a")         ;break
    case IMAGE:         slot = document.createElement("img")       ;break
    case LIST_UNORDERED:slot = document.createElement("ul")        ;break
    case LIST_ORDERED:  slot = document.createElement("ol")        ;break
    case LIST_ITEM:     slot = document.createElement("li")        ;break
    case CHECKBOX:
        let checkbox = slot = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.disabled = true;
        break
    case CODE_BLOCK:
    case CODE_FENCE:
        parent = parent.appendChild(document.createElement("pre"));
        slot   = document.createElement("code");
        break
    case TABLE:
        slot = document.createElement("table");
        break
    case TABLE_ROW:
        switch (parent.children.length) {
        case 0:
            parent = parent.appendChild(document.createElement("thead"));
            break
        case 1:
            parent = parent.appendChild(document.createElement("tbody"));
            break
        default:
            parent = parent.children[1];
        }
        slot = document.createElement("tr");
        break
    case TABLE_CELL:
        slot = document.createElement(parent.parentElement?.tagName === "THEAD" ? "th" : "td");
        break
    case EQUATION_BLOCK:  slot = document.createElement("equation-block"); break
    case EQUATION_INLINE: slot = document.createElement("equation-inline"); break
    }

    data.nodes[++data.index] = parent.appendChild(slot);
}

/** @type {Default_Renderer_End_Token} */
function default_end_token(data) {
    data.index -= 1;
}

/** @type {Default_Renderer_Add_Text} */
function default_add_text(data, text) {
    data.nodes[data.index].appendChild(document.createTextNode(text));
}

/** @type {Default_Renderer_Set_Attr} */
function default_set_attr(data, type, value) {
    data.nodes[data.index].setAttribute(attr_to_html_attr(type), value);
}

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
/**
 * The chat list container element.
 */
const chatList = gebi("chat-list");
/**
 * The chat upload button for loading conversations from JSON files.
 */
const chatUploadBtn = gebi("json-upload-input");
/**
 * The new chat button to start a new conversation.
 */
const newChatBtn = gebi("new-chat-btn");
/**
 * The sidebar container element.
 */
const sidebar = gebi("sidebar");
/**
 * The button to toggle sidebar visibility.
 */
const sidebarBtn = gebi("toggle-sidebar-btn");
/**
 * The header title showing the current chat name.
 */
const currentChatTitle = gebi("header-title");
/**
 * The model badge showing the current model (header).
 */
gebi("model-badge");
/**
 * The messages container element.
 */
const messages = gebi("messages");
/**
 * The input attachments container for displaying media attachments.
 */
const inputAttachments = gebi("input-attachments");
/**
 * Buttons for selecting who to post as (user, assistant, tool, system).
 */
const inputPostAsBtns = {
    user: gebi("post-as-user-btn"),
    assistant: gebi("post-as-assistant-btn"),
    tool: gebi("post-as-tool-btn"),
    system: gebi("post-as-system-btn")
};
/**
 * Current role for posting messages.
 */
let inputPostAs = "user";
/**
 * The button to toggle manual mode.
 */
const manualToggleBtn = gebi("manual-toggle-btn");
/**
 * The hint element shown when manual mode is active.
 */
const inputHintManualMode = gebi("input-hint-manual-mode");
/**
 * Whether manual mode is active (AI does not auto-complete).
 */
let manualMode = false;
/**
 * The input shell container element.
 */
const inputShell = gebi("input-shell");
/**
 * The message input textarea.
 */
const inputMessage = gebi("message-input");
/**
 * The file input button for attaching files.
 */
const inputAttachBtn = gebi("file-input");
/**
 * The send button for submitting messages.
 */
const inputSendBtn = gebi("send-btn");
/**
 * The stop button for cancelling ongoing completions.
 */
const stopBtn = gebi("stop-btn");
/**
 * The model badge showing the current model.
 */
const modelBadge = gebi("model-badge");
/**
 * The image element in the lightbox viewer.
 */
const lightboxImg = gebi("lightbox-img");
/**
 * The lightbox container element.
 */
const lightbox = gebi("lightbox");
/**
 * The lightbox close button.
 */
const lightboxClose = gebi("lightbox-close");
/**
 * Settings UI elements.
 */
const settings = {
    /**
     * First settings button (in header).
     */
    btn1: gebi("settings-btn"),
    /**
     * Second settings button.
     */
    btn2: gebi("settings-btn2"),
    /**
     * Settings overlay panel.
     */
    overlay: gebi("settings-overlay"),
    /**
     * Settings close button.
     */
    close: gebi("settings-close-btn"),
    /**
     * Tools settings section.
     */
    toolsSeg: gebi("cfg-tools"),
    /**
     * Settings sections for each tool group.
     */
    toolGroupSegs: Object.create(null),
    /**
     * Model to use.
     */
    model: gebi("model-select"),
    /**
     * Force the model to set a name.
     */
    forceName: gebi("cfg-force-name"),
    /**
     * Use the OpenAI API.
     */
    useOpenAIAPI: gebi("cfg-use-openai-api"),
    /**
     * Use bili proxy.
     */
    useBili: gebi("cfg-use-bili"),
    /**
     * Other request parameters (JSON).
     */
    reqParams: gebi("cfg-req-parameters"),
    /**
     * Tools enabled by default?
     */
    toolsEnabled: gebi("cfg-tools-enabled"),
};
/**
 * The conversation currently visible in the UI.
 */
let currentConversation = null;
/**
 * The cursor for any live updates. Here so that it can be removed if the
 * conversation is switched while it's being drawn.
 */
let cursor = null;
/**
 * Set the cursor element for streaming updates.
 * @param to  The cursor element, or null to clear
 */
function setCursor(to) {
    cursor = to;
}
// Set up entity selection
{
    for (const entity in inputPostAsBtns) {
        inputPostAsBtns[entity].onclick = () => {
            inputPostAs = entity;
            for (const other in inputPostAsBtns) {
                inputPostAsBtns[other].classList.toggle("selected", other === entity);
            }
            inputShell.className = `input-shell tint-${entity}`;
            inputSendBtn.className = `tint-${entity}`;
        };
    }
}
// And manual mode
manualToggleBtn.onclick = () => {
    manualMode = !manualMode;
    manualToggleBtn.classList.toggle("active", manualMode);
    inputHintManualMode.classList.toggle("visible", manualMode);
};
/**
 * Metadata for message entity types (label and icon).
 */
const entityMeta = {
    assistant: { label: 'Assistant', icon: assistant },
    user: { label: 'User', icon: user },
    tool: { label: 'Tool', icon: tool },
    system: { label: 'System', icon: system }
};
/**
 * Auto-resize the input textarea based on its content.
 */
function inputAutoResize() {
    inputMessage.style.height = "auto";
    inputMessage.style.height =
        Math.min(inputMessage.scrollHeight, 200) + "px";
}
inputMessage.oninput = inputAutoResize;
// Helper function to use SMD as a one-shot Markdown tool
function markdown(target, text) {
    const render = default_renderer(target);
    const parser$1 = parser(render);
    parser_write(parser$1, text);
    parser_end(parser$1);
}
// Sidebar toggle
sidebarBtn.onclick = (_) => {
    sidebar.classList.toggle("collapsed");
};
/**
 * Make a box for a message. Returns the actual message content part.
 * @param conv  Conversation the message belongs to
 * @param msg  Message to box
 * @param opts  Options (mainly about what else to include)
 */
function mkMsgBox(conv, msg, opts = {}) {
    const box = opts.box || dce("div");
    let meta = entityMeta[msg.role] || entityMeta.assistant;
    const loadSteps = [
        new Promise(res => setTimeout(res, 0))
    ];
    // Try to find what tool this is by looking earlier
    let suffix = "";
    if (msg.role === "tool") {
        msgLoop: for (const msg2 of conv.messages) {
            if (msg2.role !== "assistant")
                continue;
            if (typeof msg2.content !== "string") {
                for (const part of msg2.content) {
                    if (part.type === "tool_use" && part.id === msg.tool_call_id) {
                        suffix = `: ${part.name}`;
                        break msgLoop;
                    }
                }
            }
            if (msg2.tool_calls) {
                for (const tc of msg2.tool_calls) {
                    if (tc.id === msg.tool_call_id) {
                        suffix = `: ${tc.function.name}`;
                        break msgLoop;
                    }
                }
            }
        }
    }
    box.className = `msg-row entity-${msg.role}`;
    if (msg.kail_hidden)
        box.classList.add('kail-hidden');
    box.innerHTML = `
        <div class="msg-avatar">${meta.icon}</div>
        <div class="msg-content">
            <div class="msg-meta">
                <span class="msg-sender">${meta.label}${suffix}</span>
                <div class="msg-actions"></div>
            </div>
            <div class="msg-body"></div>
        </div>`;
    const body = box.children[1].children[1];
    const action = box.children[1].children[0].children[1];
    const actionBtns = {
        dlText: null,
        dlJSON: null,
        editText: null,
        editJSON: null,
        trunc: null,
        del: null
    };
    const ret = {
        box,
        body,
        action,
        actionBtns,
        load: null
    };
    // Fill in the action buttons
    function actionBtn(svg, txt) {
        const ret = dce("button");
        ret.className = "msg-action-btn";
        ret.innerHTML = `${svg}<span>${txt}</span>`;
        action.appendChild(ret);
        return ret;
    }
    function actionSep() {
        const div = dce("div");
        div.className = "msg-actions-sep";
        action.appendChild(div);
    }
    if (opts.actions !== false) {
        const detail = { conv, msg, box: ret };
        if (opts.text !== false) {
            actionBtns.dlText = actionBtn(download, "dl");
            actionBtns.dlText.onclick = () => dispatch("click-msg-dl", detail);
        }
        actionBtns.dlJSON = actionBtn((opts.text !== false) ? code : download, (opts.text !== false) ? "JSON" : "dl");
        actionBtns.dlJSON.onclick = () => dispatch("click-msg-dl-json", detail);
        actionSep();
        if (opts.text !== false) {
            actionBtns.editText = actionBtn(edit, "edit");
            actionBtns.editText.onclick = () => dispatch("click-msg-edit", detail);
        }
        actionBtns.editJSON = actionBtn((opts.text !== false) ? code : edit, (opts.text !== false) ? "JSON" : "edit");
        actionBtns.editJSON.onclick = () => dispatch("click-msg-edit-json", detail);
        actionSep();
        // Hidden state toggle button
        const hiddenBtn = actionBtn(hidden, msg.kail_hidden ? "show" : "hide");
        hiddenBtn.onclick = () => dispatch("click-msg-hidden-toggle", detail);
        actionSep();
        actionBtns.trunc = actionBtn(trunc, "trunc");
        actionBtns.trunc.onclick = () => dispatch("click-msg-trunc", detail);
        actionBtns.del = actionBtn(del, "del");
        actionBtns.del.onclick = () => dispatch("click-msg-del", detail);
    }
    if (msg.reasoning_content) {
        const rbox = mkCollapsible("reasoning");
        markdown(rbox.body, msg.reasoning_content);
        body.appendChild(rbox.box);
    }
    const content = (typeof msg.content === "string")
        ? [{ type: "text", text: msg.content }]
        : msg.content;
    for (const part of content) {
        switch (part.type) {
            case "thinking":
                {
                    const tbox = mkCollapsible("reasoning");
                    body.appendChild(tbox.box);
                    markdown(tbox.body, part.thinking);
                    break;
                }
            case "text":
                if (msg.role === "tool") {
                    const tbox = mkCollapsible("tool");
                    body.appendChild(tbox.box);
                    tbox.body.innerText = part.text;
                }
                else {
                    const p = dce("p");
                    markdown(p, part.text);
                    body.appendChild(p);
                }
                break;
            case "tool_use":
                {
                    const tbox = mkCollapsible("tool-use", `: ${part.name}`);
                    body.appendChild(tbox.box);
                    tbox.body.innerText = part.input;
                    break;
                }
            case "image_url":
            case "image":
                {
                    const img = dce("img");
                    img.className = "msg-image";
                    let url;
                    if (part.type === "image_url")
                        url = part.image_url.url;
                    else
                        url = part.source.url;
                    loadSteps.push(new Promise(res => {
                        img.onload = img.onerror = res;
                    }));
                    img.src = url;
                    img.alt = "image";
                    body.appendChild(img);
                    img.onclick = () => openLightbox(url);
                    break;
                }
            case "input_audio":
                {
                    const audio = dce("audio");
                    audio.className = "msg-image";
                    audio.controls = true;
                    audio.src = part.input_audio.url;
                    body.appendChild(audio);
                    break;
                }
            case "input_video":
                {
                    const video = dce("video");
                    video.className = "msg-image";
                    video.controls = true;
                    loadSteps.push(Promise.race([
                        new Promise(res => {
                            video.onload = video.onerror = video.onloadedmetadata =
                                video.onloadeddata = res;
                        }),
                        new Promise(res => setTimeout(res, 500))
                    ]));
                    video.src = part.input_video.url;
                    body.appendChild(video);
                    break;
                }
        }
    }
    if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
            const tbox = mkCollapsible("tool-use", `: ${tc.function.name}`);
            tbox.body.innerText = tc.function.arguments;
            body.appendChild(tbox.box);
        }
    }
    if (!opts.box)
        messages.appendChild(box);
    ret.load = Promise.all(loadSteps);
    return ret;
}
// Show an image in the lightbox
function openLightbox(src) {
    lightboxImg.src = src;
    lightbox.classList.add("visible");
}
// Close the lightbox
function closeLightbox() {
    lightbox.classList.remove("visible");
}
lightbox.onclick = lightboxClose.onclick = closeLightbox;
/**
 * Set the current conversation and put its messages in the message area.
 * @param conv  Conversation to show
 */
function setCurrentConversation(conv) {
    currentConversation = conv;
    messages.innerHTML = "";
    const loadSteps = [];
    for (const message of conv.messages) {
        const box = mkMsgBox(conv, message);
        loadSteps.push(box.load);
    }
    let name = conv.name || (conv.id + "");
    if (!conv.name && name === "-1")
        name = "New chat";
    currentChatTitle.classList.remove("editing");
    currentChatTitle.contentEditable = "false";
    currentChatTitle.innerText = name;
    (async () => {
        await Promise.all(loadSteps);
        messages.scrollTop = messages.scrollHeight;
    })();
    inputMessage.select();
}
// Collapsible trigger
function toggleCollapsible(ev) {
    ev.target.closest(".collapsible-block").classList.toggle("open");
}
/**
 * Build a collapsible box (reasoning, tool use)
 * @param type  Type of collapsible box. "tool-use" is for the assistant using a
 *              tool, and "tool" is the tool itself.
 * @param labelSuffix  Suffix to add to the label, e.g., the specific tool.
 * @returns Object containing the box element and body element
 */
function mkCollapsible(type, labelSuffix = "") {
    const cls = type === "reasoning" ? "reasoning" : "tool-use";
    const icon = type === "reasoning" ? reasoning : tool;
    const label = (type === "reasoning" ? "Reasoning" :
        type === "tool-use" ? "Tool call" :
            "Tool") + labelSuffix;
    const badge = type === "reasoning" ? "THINKING" : "TOOL";
    const box = dce("div");
    box.className = `collapsible-block ${cls}`;
    box.innerHTML = `
        <div class="collapsible-trigger collapsible-trigger-${type}">
            ${icon}
            <span class="block-label">${label}</span>
            <span class="block-badge">${badge}</span>
            <svg class="chevron" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 6 8 10 12 6"/></svg>
        </div>
        <div class="collapsible-body collapsible-body-${type}"></div>`;
    box.children[0].onclick = toggleCollapsible;
    let body = box.children[1];
    if (type === "tool-use" || type === "tool") {
        const code = dce("code");
        body.appendChild(code);
        body = code;
    }
    return { box, body };
}
/**
 * Set up the stop button.
 */
function stop(fn) {
    stopBtn.classList.toggle("visible", !!fn);
    stopBtn.onclick = fn;
}
// Settings control
function openSettings() {
    settings.overlay.classList.add("visible");
}
/**
 * Close settings modal when clicking overlay.
 * @param ev  Click event
 */
function closeSettings(ev) {
    if (ev.target === settings.overlay)
        closeSettingsDirect();
}
/**
 * Close settings modal directly.
 */
function closeSettingsDirect() {
    settings.overlay.classList.remove('visible');
}
settings.btn1.onclick = openSettings;
settings.btn2.onclick = openSettings;
settings.overlay.onclick = closeSettings;
settings.close.onclick = closeSettingsDirect;
// Allow the user to edit the chat name
currentChatTitle.onclick = () => {
    if (currentChatTitle.classList.contains("editing"))
        return;
    currentChatTitle.classList.add("editing");
    currentChatTitle.contentEditable = "true";
    currentChatTitle.focus();
    const range = document.createRange();
    range.selectNodeContents(currentChatTitle);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
};
currentChatTitle.onkeydown = (ev) => {
    if (ev.key === "Enter") {
        ev.preventDefault();
        currentChatTitle.blur();
    }
};
currentChatTitle.onblur = (_) => {
    if (!currentChatTitle.classList.contains("editing"))
        return;
    currentChatTitle.classList.remove("editing");
    currentChatTitle.contentEditable = "false";
    const title = currentChatTitle.textContent.trim();
    if (title)
        currentConversation.name = title;
    else
        delete currentConversation.name;
    dispatch("conversation.name", { conv: currentConversation });
};
// Escape is the ultimate closer
document.body.onkeydown = (ev) => {
    if (ev.key === "Escape") {
        ev.preventDefault();
        closeLightbox();
        closeSettingsDirect();
    }
};

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
const lf = localforage.createInstance({
    name: "kail"
});
const lkf = new LockableForage(lf);
/**
 * All current conversation names.
 */
let conversationNames = await (async () => {
    const cvn = await lf.getItem("conversationNames");
    if (cvn)
        return cvn;
    // No record of conversation names; maybe old-style conversations array
    const cv = await lf.getItem("conversations");
    const ret = Object.create(null);
    if (!cv)
        return ret;
    for (const id of cv) {
        const cvi = await lf.getItem(`conv${id}`);
        if (!cvi)
            continue;
        cvi.id = id;
        ret[id] = cvi.name || null;
    }
    await lf.setItem("conversationNames", ret);
    return ret;
})();
/**
 * Perform an action with locked conversation names.
 */
async function lockConversationNames(criticalSection) {
    await lkf.lock("conversationNames", async () => {
        conversationNames =
            await lf.getItem("conversationNames") || Object.create(null);
        await criticalSection();
        const ids = Object.keys(conversationNames).map(x => +x);
        await lf.setItem("conversations", ids);
        await lf.setItem("conversationNames", conversationNames);
    });
}
/**
 * Currently open conversations, in the sense of conversations that are
 * currently being modified. This is so that we open the currently active
 * version instead of the stale version in the database.
 */
const openConversations = Object.create(null);
/**
 * Get a conversation by id.
 */
async function getConversation(id) {
    if (id in openConversations)
        return openConversations[id];
    if (!(id in conversationNames)) {
        await lockConversationNames(async () => { });
        if (!(id in conversationNames))
            return null;
    }
    return lf.getItem(`conv${id}`);
}
/**
 * The buttons in the chat list for each conversation.
 */
const conversationButtons = Object.create(null);
/**
 * Mark a conversation as open (currently running).
 */
function openConversation(conv) {
    openConversations[conv.id] = conv;
    const btn = conversationButtons[conv.id];
    if (btn)
        btn.icon.innerHTML = loading;
}
/**
 * Mark a conversation as closed (not currently running).
 */
function closeConversation(conv) {
    delete openConversations[conv.id];
    const btn = conversationButtons[conv.id];
    if (btn)
        btn.icon.innerHTML = chat;
}
/**
 * Create a chat list box element for a conversation.
 * @param id  ID of the conversation to push
 * @param name  Name of the conversation to push
 * @returns Object containing the box element and its sub-elements
 */
function chatListBox(id, name) {
    const box = dce("div");
    box.className = "chat-item";
    box.innerHTML = `
        <span>${chat}</span>
        <span class="chat-item-label"></span>
        <div class="chat-item-actions">
            <button class="chat-action-btn" title="Download as JSON">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v8M5 7l3 3 3-3"/><rect x="2" y="11" width="12" height="3" rx="1"/></svg>
            </button>
            <button class="chat-action-btn danger" title="Delete conversation">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 4 4 14 12 14 13 4"/><line x1="2" y1="4" x2="14" y2="4"/><path d="M6 4V2h4v2"/></svg>
            </button>
        </div>`;
    if (chatList.hasChildNodes())
        chatList.insertBefore(box, chatList.children[0]);
    else
        chatList.appendChild(box);
    box.onclick = async () => {
        for (const chat of chatList.children)
            chat.classList.remove("active");
        box.classList.add("active");
        setCurrentConversation({
            id: -1,
            name: "Loading...",
            messages: []
        });
        const conv = await getConversation(id);
        if (conv) {
            setCurrentConversation(conv);
            setCursor(null);
        }
        else
            newConversation();
    };
    const icon = box.children[0];
    const title = box.children[1];
    title.innerText = title.title = name || (id + "");
    const dl = box.children[2].children[0];
    dl.onclick = async () => {
        const fn = `${id}.json`;
        const conv = await getConversation(id);
        const file = new File([
            JSON.stringify(conv, null, 2)
        ], fn, {
            type: "application/json"
        });
        const url = URL.createObjectURL(file);
        const a = dce("a");
        a.href = url;
        a.download = fn;
        a.click();
        URL.revokeObjectURL(url);
    };
    const del = box.children[2].children[1];
    del.onclick = ev => {
        const yes = confirm(`Are you sure? “${name || id}” will be deleted and cannot be recovered unless you've backed it up.`);
        if (!yes)
            return;
        ev.stopPropagation();
        // Remove the conversation
        box.remove();
        delete conversationButtons[id];
        lf.removeItem(`conv${id}`);
        lockConversationNames(async () => {
            delete conversationNames[id];
        });
        // And clear the UI if it's current
        if (currentConversation && currentConversation.id === id)
            newConversation();
    };
    const ret = {
        box,
        icon,
        title,
        dl,
        del
    };
    conversationButtons[id] = ret;
    return ret;
}
/**
 * Push a conversation to the conversation list.
 * @param id  ID of the conversation to push
 * @param name  Name of the conversation to push
 */
async function convListPush(id, name) {
    return chatListBox(id, name);
}
for (const convId in conversationNames)
    await convListPush(+convId, conversationNames[convId]);
// Watch for conversation names to change
events.addEventListener("conversation.name", (ev) => {
    const conv = ev.detail.conv;
    const name = conv.name || null;
    if (!name)
        delete conv.name;
    const dispName = name || (conv.id + "");
    const btn = conversationButtons[conv.id];
    if (btn)
        btn.title.innerText = btn.title.title = dispName;
    if (conv === currentConversation)
        currentChatTitle.innerText = dispName;
    lockConversationNames(async () => {
        conversationNames[conv.id] = name;
    });
});
/**
 * Start a new conversation. Does *not* add it to any lists, as it doesn't
 * formally exist until it has messages in it.
 */
async function newConversation() {
    for (const chat of chatList.children)
        chat.classList.remove("active");
    setCurrentConversation({
        id: -1,
        messages: []
    });
    setCursor(null);
}
newChatBtn.onclick = newConversation;
newConversation();
/**
 * Push a message to a conversation. Will also push the conversation to the
 * conversation list if applicable.
 * @param conv  Conversation to modify
 * @param msg  Message to push
 */
async function convPush(conv, msg) {
    if (msg)
        conv.messages.push(msg);
    if (conv.id < 0) {
        await lockConversationNames(async () => {
            let maxConversationId = -1;
            for (const id in conversationNames) {
                if (+id > maxConversationId)
                    maxConversationId = +id;
            }
            conv.id = maxConversationId + 1;
            conversationNames[conv.id] = conv.name || null;
            if (currentConversation === conv)
                currentChatTitle.innerText = conv.name || (conv.id + "");
            const btn = await convListPush(conv.id, conv.name || null);
            for (const chat of chatList.children)
                chat.classList.remove("active");
            btn.box.classList.add("active");
        });
    }
    await lf.setItem(`conv${conv.id}`, conv);
}
// Ability to upload conversations
chatUploadBtn.onchange = async () => {
    for (const file of chatUploadBtn.files) {
        try {
            const conv = JSON.parse(await file.text());
            if (!(conv.messages instanceof Array))
                throw Error("This does not appear to be a conversation");
            conv.id = -1;
            setCurrentConversation(conv);
            await convPush(conv, null);
        }
        catch (ex) {
            alert(`Error loading ${file.name}: ${ex}`);
        }
    }
};
// Settings live here because this is where all saving and loading goes
const models = await (async () => {
    try {
        const f = await fetch("/v1/models");
        const m = await f.json();
        return m.data.map((x) => x.id);
    }
    catch (ex) {
        console.error(ex);
        return ["default"];
    }
})();
for (const model of models) {
    const opt = dce("option");
    opt.value = model;
    opt.innerText = model;
    settings.model.appendChild(opt);
}
// Generic settings saving
async function settingValue(el, save) {
    el.addEventListener("change", () => {
        lf.setItem(`settings-${save}`, el.value);
    });
    const saved = await lf.getItem(`settings-${save}`);
    if (typeof saved === "string")
        el.value = saved;
}
async function settingCheckbox(el, save) {
    el.addEventListener("change", () => {
        lf.setItem(`settings-${save}`, el.checked);
    });
    const saved = await lf.getItem(`settings-${save}`);
    if (typeof saved === "boolean")
        el.checked = saved;
}
// Model saving
async function onModelChange() {
    KAIL.model = settings.model.value;
    modelBadge.innerText = settings.model.value;
}
await settingValue(settings.model, "model");
settings.model.onchange = onModelChange;
if (!settings.model.value)
    settings.model.value = models[0];
onModelChange();
// Other settings
await settingCheckbox(settings.forceName, "force-name");
await settingCheckbox(settings.useOpenAIAPI, "use-openai-api");
await settingCheckbox(settings.useBili, "use-bili");
await settingValue(settings.reqParams, "req-parameters");
await settingCheckbox(settings.toolsEnabled, "tools-enabled");
// Add a toggle for a tool
async function settingAddTool(groupId, group, tool) {
    // First set up the group box
    let groupBox;
    let groupDefaultChk;
    if (!settings.toolGroupSegs[groupId]) {
        groupBox = settings.toolGroupSegs[groupId] = dce("div");
        groupBox.innerHTML = `
            <div class="settings-section-title">Tool: ${group.name}</div>
        `;
        settings.toolsSeg.appendChild(groupBox);
        const groupDefault = dce("div");
        groupDefault.className = "settings-row";
        groupDefault.innerHTML = `
            <div class="settings-row-info">
                <div class="settings-row-label">Default for ${group.name.replace(/[^a-zA-Z0-9: _-]/g, "_")}</div>
                <div class="settings-row-desc">Enable this tool group by default?</div>
            </div>
            <label class="toggle">
                <input type="checkbox" ${settings.toolsEnabled.checked ? "checked " : ""}/>
                <span class="toggle-slider"></span>
            </label>
        `;
        groupBox.appendChild(groupDefault);
        groupDefaultChk = groupDefault.children[1].children[0];
        await settingCheckbox(groupDefaultChk, `tool-group-enabled-${groupId}`);
    }
    else {
        groupBox = settings.toolGroupSegs[groupId];
        groupDefaultChk = groupBox.children[1].children[1].children[0];
    }
    const box = dce("div");
    box.className = "settings-row";
    box.innerHTML = `
        <div class="settings-row-info">
            <div class="settings-row-label">${tool.name.replace(/[^a-zA-Z0-9_-]/g, "_")}</div>
        </div>
        <label class="toggle">
            <input type="checkbox" ${groupDefaultChk.checked ? "checked " : ""}/>
            <span class="toggle-slider"></span>
        </label>
    `;
    groupBox.appendChild(box);
    const el = box.children[1].children[0];
    await settingCheckbox(el, `tool-enabled-${tool.name}`);
    el.onchange = () => {
        tool.enabled = el.checked;
    };
    tool.enabled = el.checked;
    events.addEventListener("tools-enabled-default", (_) => {
        el.checked = settings.toolsEnabled.checked;
        el.dispatchEvent(new Event("change"));
        groupDefaultChk.checked = settings.toolsEnabled.checked;
        groupDefaultChk.dispatchEvent(new Event("change"));
    });
    groupDefaultChk.addEventListener("change", _ => {
        el.checked = groupDefaultChk.checked;
        el.dispatchEvent(new Event("change"));
    });
}
events.addEventListener("register-tool", (ev) => {
    settingAddTool(ev.detail.groupId, ev.detail.group, ev.detail.tool);
});
// Change all tools when the default is changed
settings.toolsEnabled.onchange = () => {
    dispatch("tools-enabled-default", null);
};

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
// Cache of images converted to lossy formats
const lossyImageCache = new WeakMap();
/**
 * Convert an image to a lossy format (JPEG/WebP) for compatibility with
 * models that have data size limits.
 * @param image  Image to convert
 * @returns The image, possibly in a lossy format
 */
async function lossyImage(image) {
    if (lossyImageCache.has(image))
        return lossyImageCache.get(image);
    // 1. Convert it to an Image
    const img = new Image();
    if (image.type === "image_url")
        img.src = image.image_url.url;
    else
        img.src = image.source.url;
    {
        const ok = await new Promise(res => {
            img.onload = () => res(true);
            img.onerror = () => res(false);
        });
        if (!ok) {
            lossyImageCache.set(image, image);
            return image;
        }
    }
    // 2. Draw it on a canvas
    const canvas = new OffscreenCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    // 3. Try formats
    let ret = null;
    async function tryFormat(mime, quality) {
        const blob = await canvas.convertToBlob({
            type: mime,
            quality
        });
        if (!blob.type.startsWith(mime))
            return false;
        const rdr = new FileReader();
        const rdrP = new Promise(res => {
            rdr.onload = () => {
                ret = rdr.result;
                res(true);
            };
            rdr.onerror = () => res(false);
        });
        rdr.readAsDataURL(blob);
        return await rdrP;
    }
    //(await tryFormat("image/webp", 0.8)) ||
    (await tryFormat("image/jpeg", 0.9));
    if (ret) {
        let lossy;
        if (image.type === "image_url") {
            lossy = {
                type: "image_url",
                image_url: { url: ret }
            };
        }
        else {
            lossy = {
                type: "image",
                source: {
                    type: "url",
                    url: ret
                }
            };
        }
        lossyImageCache.set(image, lossy);
        return lossy;
    }
    else {
        lossyImageCache.set(image, image);
        return image;
    }
}
/**
 * Convert all images in a conversation to lossy formats for compatibility.
 * @param conv  Conversation to convert
 * @returns Copy of conversation with lossy images
 */
async function lossyConversation(conv) {
    const ret = [];
    for (const c of conv) {
        if (typeof c.content === "string" ||
            c.content.findIndex(x => x.type === "image_url") < 0) {
            ret.push(c);
            continue;
        }
        const cc = {};
        Object.assign(cc, c);
        cc.content = [];
        for (const part of c.content) {
            if (part.type !== "image_url") {
                cc.content.push(part);
                continue;
            }
            cc.content.push(await lossyImage(part));
        }
        ret.push(cc);
    }
    return ret;
}
/**
 * Fix up data in messages for compatibility. Removes hidden messages and
 * metadata, and removes data: URI headers from audio and video data for
 * llama.cpp compatibility.
 * @param conv  Conversation to fix up
 * @param api  API to use (OpenAI or Anthropic)
 * @returns Copy of conversation with fixed up data URLs
 */
function dataFixup(conv, api) {
    const ret = [];
    for (const c of conv) {
        if (c.kail_hidden)
            continue;
        if (typeof c.content === "string") {
            let cc = c;
            // Perhaps lift reasoning content
            if (api === "anthropic" && (c.reasoning_content || c.tool_calls)) {
                cc = {
                    role: c.role,
                    content: [{
                            type: "text",
                            text: c.content
                        }]
                };
                // Lift reasoning
                if (c.reasoning_content) {
                    cc.content.unshift({
                        type: "thinking",
                        thinking: c.reasoning_content
                    });
                }
                // Lift tool calls
                if (api === "anthropic" && c.tool_calls) {
                    for (const tc of c.tool_calls) {
                        cc.content.push({
                            type: "tool_use",
                            id: tc.id,
                            name: tc.function.name,
                            input: tc.function.arguments
                        });
                    }
                }
            }
            ret.push(cc);
            continue;
        }
        // Modify the content to fit the API
        const cc = {};
        Object.assign(cc, c);
        cc.content = [];
        if (cc.tool_calls)
            cc.tool_calls = cc.tool_calls.slice(0);
        if (api === "anthropic" && c.reasoning_content) {
            cc.content.push({
                type: "thinking",
                thinking: c.reasoning_content
            });
            delete cc.reasoning_content;
        }
        for (const part of c.content) {
            let pp = {};
            Object.assign(pp, part);
            delete pp._meta;
            // Audio and video is really just meant to be Base64
            if (part.type === "input_audio" ||
                part.type === "input_video") {
                let url;
                if (part.type === "input_audio")
                    url = part.input_audio.url;
                else
                    url = part.input_video.url;
                const data = {
                    data: url.slice(url.indexOf(",") + 1)
                };
                if (part.type === "input_audio")
                    pp.input_audio = data;
                else
                    pp.input_video = data;
            }
            // Convert between APIs
            if (api === "openai") {
                if (part.type === "thinking") {
                    if (typeof cc.reasoning_content !== "string")
                        cc.reasoning_content = "";
                    cc.reasoning_content += part.thinking;
                    continue;
                }
                else if (part.type === "tool_use") {
                    cc.tool_calls = cc.tool_calls || [];
                    cc.tool_calls.push({
                        type: "function",
                        id: part.id,
                        function: {
                            name: part.name,
                            arguments: part.input
                        }
                    });
                    continue;
                }
                else if (part.type === "image") {
                    pp = {
                        type: "image_url",
                        image_url: {
                            url: part.source.url
                        }
                    };
                }
            }
            else { // anthropic
                if (part.type === "tool_use") {
                    pp = {
                        type: "tool_use",
                        id: part.id,
                        name: part.name,
                        input: JSON.parse(part.input)
                    };
                }
                else if (part.type === "image_url") {
                    pp = {
                        type: "image",
                        source: {
                            type: "url",
                            url: part.image_url.url
                        }
                    };
                }
            }
            cc.content.push(pp);
        }
        // Modify tool calls to fit the API
        if (api === "anthropic" && c.tool_calls) {
            for (const tc of c.tool_calls) {
                cc.content.push({
                    type: "tool_use",
                    id: tc.id,
                    name: tc.function.name,
                    input: tc.function.arguments
                });
            }
            delete cc.tool_calls;
        }
        // If we just flattened the content down to a single text, replace it
        if (cc.content.length === 1 &&
            cc.content[0].type === "text") {
            cc.content = cc.content[0].text;
        }
        ret.push(cc);
    }
    return ret;
}
/**
 * Regularize delta messages from whichever API (OpenAI or Anthropic).
 * @param delta  The delta message to regularize
 * @returns The delta to apply, or null if none
 */
function deltaRegularize(delta) {
    // Metadata
    if (!delta || delta.type === "message_start")
        return null;
    const ret = {
        index: -1,
        content: null
    };
    if (delta.choices) {
        // OpenAI API
        if (!delta.choices[0] || !delta.choices[0].delta) {
            // More metadata
            return null;
        }
        delta = delta.choices[0].delta;
        if (delta.reasoning_content) {
            ret.content = {
                type: "thinking",
                thinking: delta.reasoning_content
            };
        }
        else if (delta.tool_calls) {
            if (delta.tool_calls.length !== 1) {
                throw new Error(`Cannot accept multiple tool calls in one delta: ${JSON.stringify(delta)}`);
            }
            const tool_call = delta.tool_calls[0];
            const tc = {
                type: "tool_use",
                id: "",
                name: "",
                input: ""
            };
            if (tool_call.index)
                ret.index = tool_call.index;
            if (tool_call.id)
                tc.id = tool_call.id;
            if (tool_call.function) {
                if (tool_call.function.name)
                    tc.name = tool_call.function.name;
                if (tool_call.function.arguments)
                    tc.input = tool_call.function.arguments;
            }
            ret.content = tc;
        }
        else if (typeof delta.content === "string") {
            ret.content = {
                type: "text",
                text: delta.content
            };
        }
        else {
            if (delta.content === null || Object.keys(delta).length === 0) {
                // Just a keepalive
                return null;
            }
            throw new Error(`Unrecognized OpenAI delta: ${JSON.stringify(delta)}`);
        }
        return ret;
    }
    else if (delta.type) {
        // Anthropic API
        if (delta.type === "content_block_start") {
            ret.index = delta.index;
            delta = delta.content_block;
        }
        else if (delta.type === "content_block_delta") {
            ret.index = delta.index;
            delta = delta.delta;
        }
        switch (delta.type) {
            case "thinking":
            case "thinking_delta":
                ret.content = {
                    type: "thinking",
                    thinking: delta.thinking
                };
                break;
            case "tool_use":
            case "input_json":
            case "input_json_delta":
                {
                    let recognized = false;
                    const tc = {
                        type: "tool_use"
                    };
                    if (delta.id)
                        tc.id = delta.id;
                    if (delta.name) {
                        recognized = true;
                        tc.name = delta.name;
                    }
                    if (delta.partial_json) {
                        recognized = true;
                        tc.input = delta.partial_json;
                    }
                    if (!recognized) {
                        throw new Error(`Unrecognized Anthropic tool call: ${JSON.stringify(delta)}`);
                    }
                    ret.content = tc;
                    break;
                }
            case "text":
            case "text_delta":
                ret.content = {
                    type: "text",
                    text: delta.text
                };
                break;
            case "signature":
            case "signature_delta":
            case "content_block_stop":
            case "message_delta":
            case "message_stop":
                return null;
            default:
                throw new Error(`Unrecognized Anthropic delta: ${JSON.stringify(delta)}`);
        }
        return ret;
    }
    throw new Error(`Unrecognized delta: ${JSON.stringify(delta)}`);
}

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
// This is the web client, so the host is local
KAIL.host = "";
/**
 * Perform completion steps on this conversation. What exactly constitutes
 * completion steps depends on the conversation, but generally, a user message
 * expects a response, and an assistant message may want to use a tool.
 * @param conv  Conversation to complete
 */
async function complete(conv) {
    openConversation(conv);
    const turns = [];
    for (const nm in KAIL.tools) {
        const tool = KAIL.tools[nm];
        if (tool.turn && tool.enabled)
            turns.push(tool.turn);
    }
    while (true) {
        const lastMessage = conv.messages[conv.messages.length - 1];
        if (!lastMessage)
            break;
        // Check any turn tools
        {
            let changedHistory = false;
            let redo = false;
            for (const turn of turns) {
                const res = await turn(conv);
                if (res) {
                    if (res.changedHistory)
                        changedHistory = true;
                    if (res.redoTurn) {
                        redo = true;
                        break;
                    }
                }
            }
            if (changedHistory) {
                await convPush(conv, null);
                if (currentConversation === conv)
                    setCurrentConversation(conv);
            }
            if (redo)
                continue;
        }
        // Collect tool calls
        let toolCalls = null;
        if (lastMessage.role === "assistant") {
            toolCalls = [];
            if (typeof lastMessage.content !== "string") {
                toolCalls.push.apply(toolCalls, lastMessage.content.filter(x => x.type === "tool_use"));
            }
            if (lastMessage.tool_calls) {
                toolCalls.push.apply(toolCalls, lastMessage.tool_calls);
            }
        }
        if (lastMessage.role === "user" ||
            lastMessage.role === "tool") {
            if (manualMode)
                break;
            // Need assistant completion
            if (!await completeAssistant(conv))
                break;
        }
        else if (toolCalls && toolCalls.length) {
            // Assistant message, but with function calls
            for (const tca of toolCalls) {
                // Regularize
                let id;
                let name;
                let args;
                if (tca.function) {
                    const tc = tca;
                    id = tc.id;
                    name = tc.function.name;
                    args = tc.function.arguments;
                }
                else {
                    const tc = tca;
                    id = tc.id;
                    name = tc.name;
                    args = tc.input;
                }
                const tool = KAIL.tools[name];
                const msg = {
                    role: "tool",
                    tool_call_id: id,
                    content: ""
                };
                if (lastMessage.kail_hidden)
                    msg.kail_hidden = true;
                // Make the message box early so that it doesn't seem stuck
                let loadingBox = null;
                if (currentConversation === conv) {
                    loadingBox = mkMsgBox(conv, msg);
                    loadingBox.body.innerText = "...";
                    await loadingBox.load;
                    messages.scrollTop = messages.scrollHeight;
                }
                const p = (async () => {
                    if (tool) {
                        try {
                            return await tool.function(conv, args);
                        }
                        catch (ex) {
                            return `ERROR: ${ex}`;
                        }
                    }
                    else {
                        return "";
                    }
                })();
                const stopP = new Promise(res => {
                    stop(() => res("ERROR: Canceled"));
                });
                const toolRes = await Promise.race([p, stopP]);
                let changedHistory = false;
                if (toolRes.response) {
                    const act = toolRes;
                    msg.content = act.response;
                    if (act.meta)
                        msg._meta = act.meta;
                    changedHistory = !!act.changedHistory;
                }
                else {
                    msg.content = toolRes;
                }
                stop(null);
                /* MCP is allowed to send some alt formats that we don't/can't
                 * support. */
                if (msg.content instanceof Array) {
                    for (let pi = 0; pi < msg.content.length; pi++) {
                        const part = msg.content[pi];
                        if (part.type === "image") {
                            part.type = "image_url";
                            part.image_url = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;
                        }
                        else if (part.type === "audio") {
                            part.type = "input_audio";
                            part.input_audio = {
                                url: `data:${part.mimeType};base64,${part.data}`
                            };
                            delete part.mimeType;
                            delete part.data;
                        }
                        else if (part.type === "resource_link") {
                            msg.content.splice(pi, 1);
                            pi--;
                        }
                    }
                }
                await convPush(conv, msg);
                if (changedHistory && currentConversation === conv) {
                    // Change all boxes
                    setCurrentConversation(conv);
                }
                else {
                    // Just fix the current one
                    if (loadingBox)
                        loadingBox.box.remove();
                    if (currentConversation === conv) {
                        const box = mkMsgBox(conv, msg);
                        await box.load;
                        messages.scrollTop = messages.scrollHeight;
                    }
                }
            }
        }
        else {
            // Complete
            break;
        }
    }
    closeConversation(conv);
}
/**
 * Complete an assistant message (call the AI) and handle streaming response.
 * @param conv  Conversation to complete
 * @returns True if completion succeeded, false if cancelled or failed
 */
async function completeAssistant(conv) {
    var _a, e_1, _b, _c;
    const msg = conv.inProgress = {
        role: "assistant",
        content: []
    };
    let cursor$1 = null;
    let box = null;
    let smdNode = null;
    let smdRender = null;
    let smdParser = null;
    let toolCalls = [];
    let currentToolCall = null;
    let forcingName = false;
    function customCursor(f) {
        return function (data) {
            try {
                cursor$1.remove();
            }
            catch (ex) { }
            const ret = f.apply(void 0, arguments);
            try {
                data.nodes[data.index].appendChild(cursor$1);
            }
            catch (ex) { }
            return ret;
        };
    }
    function mkSMD(node) {
        smdRender = default_renderer(node);
        smdRender.add_token = customCursor(default_add_token);
        smdRender.end_token = customCursor(default_end_token);
        smdRender.add_text = customCursor(default_add_text);
        smdParser = parser(smdRender);
        smdNode = node;
    }
    function getCursor() {
        cursor$1 = cursor;
        if (!cursor$1) {
            box = mkMsgBox(conv, msg);
            cursor$1 = dce("span");
            cursor$1.className = "streaming-cursor";
            setCursor(cursor$1);
            box.body.appendChild(cursor$1);
            mkSMD(box.body);
        }
    }
    function moveCursor(to) {
        parser_end(smdParser);
        to.appendChild(cursor$1);
        mkSMD(to);
    }
    function insertAtCursor(text, tool = false) {
        if (tool) {
            const lines = text.split("\n");
            for (let li = 0; li < lines.length; li++) {
                const line = lines[li];
                if (li > 0)
                    cursor$1.insertAdjacentHTML("beforebegin", "<br/>");
                cursor$1.insertAdjacentText("beforebegin", line);
            }
        }
        else {
            parser_write(smdParser, text);
        }
    }
    if (conv === currentConversation) {
        getCursor();
        messages.scrollTop = messages.scrollHeight;
    }
    try {
        const api = settings.useOpenAIAPI.checked
            ? "openai" : "anthropic";
        const inputMessages = await dataFixup(conv.messages, api);
        // Set up our query with the settings
        const req = {
            model: KAIL.model,
            stream: true,
            messages: inputMessages
        };
        if (api === "anthropic") {
            req.tools = Object.values(KAIL.tools)
                .filter(x => x.function && x.enabled)
                .map(x => ({
                name: x.name,
                description: x.schema.function.description,
                input_schema: x.schema.function.parameters
            }));
            req.max_tokens = 1024 * 1024 * 1024;
        }
        else if (api === "openai") {
            req.tools = Object.values(KAIL.tools)
                .filter(x => x.function && x.enabled)
                .map(x => x.schema);
        }
        else
            throw Error("unreachable");
        // Force naming
        if (!conv.name &&
            settings.forceName.checked &&
            KAIL.tools["set_chat_name"] &&
            KAIL.tools["set_chat_name"].enabled) {
            // Force the AI to set a chat title first
            req.tool_choice = (api === "openai")
                ? "required"
                : { "type": "tool", "name": "set_chat_name" };
            if (conv.messages.findIndex(x => x.role === "assistant") >= 0) {
                /* It just used some other tool, so really *force it* to name
                 * the chat */
                if (api === "openai") {
                    req.tools = req.tools.filter((x) => x.function.name === "set_chat_name");
                }
                else {
                    req.tools = req.tools.filter((x) => x.name === "set_chat_name");
                }
                req.thinking_budget_tokens =
                    req.reasoning_budget_tokens =
                        0;
                req.max_completion_tokens = 1024;
                req.chat_template_kwargs = {
                    enable_thinking: false
                };
                msg.kail_hidden = true;
                forcingName = true;
            }
        }
        // Other request parameters
        {
            const reqParams = settings.reqParams.value.trim();
            if (reqParams)
                Object.assign(req, JSON.parse(reqParams));
        }
        const bili = settings.useBili.checked ? "/bili" : "";
        // Prepare for stopping
        const abortC = new AbortController();
        stop(() => abortC.abort());
        // Query the AI
        const reqInit = {
            signal: abortC.signal,
            method: "POST",
            headers: {
                "content-type": "application/json"
            },
            body: JSON.stringify(req)
        };
        const apiTarget = (api === "openai") ? "chat/completions" : "messages";
        let f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);
        if (f.status === 413 /* content too large */) {
            // Try lossy
            req.messages = await lossyConversation(inputMessages);
            reqInit.body = JSON.stringify(req);
            f = await fetch(`${KAIL.host}${bili}/v1/${apiTarget}`, reqInit);
        }
        if (f.status < 200 || f.status >= 300) {
            let detail = null;
            try {
                detail = await f.json();
            }
            catch (ex) { }
            throw Error(`${f.status} ${f.statusText}: ${JSON.stringify(detail)}`);
        }
        // Get and stream the content
        let input = "";
        const tdr = new TextDecoderStream();
        f.body.pipeTo(tdr.writable);
        try {
            for (var _d = true, _e = __asyncValues(tdr.readable), _f; _f = await _e.next(), _a = _f.done, !_a; _d = true) {
                _c = _f.value;
                _d = false;
                const chunk = _c;
                input += chunk;
                const lines = input.split("\n");
                input = lines.pop();
                for (const line of lines) {
                    if (!line || line[0] === ":")
                        continue;
                    const parts = /^([^:]*): *(.*)/.exec(line);
                    if (!parts) {
                        throw Error(`Invalid data from completion server: ${JSON.stringify(line)}`);
                    }
                    if (parts[1] !== "data")
                        continue;
                    if (parts[2][0] === "[")
                        continue;
                    const delta = deltaRegularize(JSON.parse(parts[2]));
                    if (!delta)
                        continue;
                    // To handle scrolling non-aggressively
                    const scrolledToBottom = messages.scrollHeight -
                        messages.scrollTop -
                        messages.clientHeight <= 4;
                    // Get out the current content part
                    let contentPart;
                    if (delta.content.type !== "none" &&
                        (api !== "openai" || delta.content.type !== "tool_use")) {
                        const content = msg.content;
                        let idx = delta.index;
                        if (idx < 0) {
                            /* Check if we should be using the last one or making a
                             * new one. */
                            if (msg.content.length > 0 &&
                                (delta.content.type === "thinking" ||
                                    delta.content.type === "text" ||
                                    delta.content.type === "tool_use")) {
                                idx = msg.content.length - 1;
                                contentPart = content[idx];
                                if (contentPart.type !== delta.content.type)
                                    idx++;
                            }
                            else {
                                idx = msg.content.length;
                            }
                        }
                        // Get up to this part
                        while (idx > msg.content.length) {
                            msg.content.push({
                                type: "thinking",
                                thinking: ""
                            });
                        }
                        // And possibly append it
                        if (idx >= msg.content.length) {
                            if (delta.content.type === "thinking") {
                                content.push({
                                    type: "thinking",
                                    thinking: ""
                                });
                            }
                            else if (delta.content.type === "text") {
                                content.push({
                                    type: "text",
                                    text: ""
                                });
                            }
                            else if (delta.content.type === "tool_use") {
                                content.push({
                                    type: "tool_use",
                                    id: "",
                                    name: "",
                                    input: ""
                                });
                            }
                            else {
                                content.push(delta.content);
                                /* We've already consumed this content, so don't try to
                                 * re-append it. */
                                delta.content = {
                                    type: "none"
                                };
                            }
                        }
                        contentPart = content[idx];
                    }
                    // Append this delta, whatever it may be
                    switch (delta.content.type) {
                        case "thinking":
                            if (conv === currentConversation) {
                                getCursor();
                                let node = cursor$1.parentNode;
                                let inReasoning = false;
                                while (node) {
                                    if (node.classList &&
                                        node.classList.contains("collapsible-body-reasoning")) {
                                        inReasoning = true;
                                        break;
                                    }
                                    node = node.parentNode;
                                }
                                if (!inReasoning) {
                                    const rbox = mkCollapsible("reasoning");
                                    box.body.appendChild(rbox.box);
                                    moveCursor(rbox.body);
                                }
                                insertAtCursor(delta.content.thinking);
                            }
                            contentPart.thinking +=
                                delta.content.thinking;
                            break;
                        case "tool_use":
                            {
                                // For tool use we need to do our own selection
                                let tc = contentPart;
                                if (api === "openai") {
                                    if (delta.index < 0 && delta.content.id) {
                                        // Try to find it by ID
                                        for (let tcidx = 0; tcidx < toolCalls.length; tcidx++) {
                                            if (toolCalls[tcidx].id === delta.content.id) {
                                                delta.index = tcidx;
                                                break;
                                            }
                                        }
                                        if (delta.index < 0) {
                                            // Didn't find it, make a new one
                                            delta.index = toolCalls.length;
                                        }
                                    }
                                    if (delta.index < 0) {
                                        // Use the most recent one or start fresh
                                        if (toolCalls.length)
                                            delta.index = toolCalls.length - 1;
                                        else
                                            delta.index = 0;
                                    }
                                    while (delta.index >= toolCalls.length) {
                                        tc = {
                                            type: "tool_use",
                                            id: "",
                                            name: "",
                                            input: ""
                                        };
                                        toolCalls.push(tc);
                                        msg.content.push(tc);
                                    }
                                    tc = toolCalls[delta.index];
                                }
                                // We need to detect when we've changed tools by ID
                                if (delta.content.id && tc.id &&
                                    delta.content.id !== tc.id) {
                                    tc = {
                                        type: "tool_use",
                                        id: "",
                                        name: "",
                                        input: ""
                                    };
                                    msg.content.push(tc);
                                }
                                if (delta.content.id)
                                    tc.id += delta.content.id;
                                if (delta.content.call_id) {
                                    tc.call_id = tc.call_id || "";
                                    tc.call_id += delta.content.call_id;
                                }
                                if (delta.content.name)
                                    tc.name += delta.content.name;
                                if (delta.content.input)
                                    tc.input += delta.content.input;
                                if (conv === currentConversation && tc.name) {
                                    getCursor();
                                    if (tc !== currentToolCall) {
                                        // No tool call content yet, so make the box
                                        const tbox = mkCollapsible("tool-use", `: ${tc.name}`);
                                        box.body.appendChild(tbox.box);
                                        moveCursor(tbox.body);
                                    }
                                    if (delta.content.input)
                                        insertAtCursor(delta.content.input, true);
                                }
                                currentToolCall = tc;
                                break;
                            }
                        case "text":
                            if (conv === currentConversation) {
                                getCursor();
                                if (smdNode !== box.body) {
                                    /* There was reasoning, so put the cursor out of the
                                     * reasoning box */
                                    moveCursor(box.body);
                                }
                                insertAtCursor(delta.content.text);
                            }
                            contentPart.text +=
                                delta.content.text;
                            break;
                        case "none":
                            // Introduced by our own system
                            break;
                        default:
                            throw new Error(`Unexpected delta type ${delta.content.type}`);
                    }
                    // Conditionally keep it scrolled
                    if (scrolledToBottom) {
                        messages.scrollTop = messages.scrollHeight;
                        await new Promise(res => setTimeout(res, 0));
                        messages.scrollTop = messages.scrollHeight;
                    }
                }
            }
        }
        catch (e_1_1) { e_1 = { error: e_1_1 }; }
        finally {
            try {
                if (!_d && !_a && (_b = _e.return)) await _b.call(_e);
            }
            finally { if (e_1) throw e_1.error; }
        }
        if (cursor$1)
            cursor$1.remove();
    }
    catch (ex) {
        msg.role = "system";
        msg.content.push({
            type: "text",
            text: `\n\nERROR: ${ex}`
        });
    }
    stop(null);
    setCursor(null);
    if (conv.inProgress) {
        let msg = conv.inProgress;
        delete conv.inProgress;
        /* Our deltas always make Anthropic-style messages. Regularize them back to
         * OpenAI if we're not on the Anthropic API. */
        if (settings.useOpenAIAPI.checked)
            msg = dataFixup([msg], "openai")[0];
        if (forcingName) {
            if (msg.role === "system" || !msg.tool_calls || !msg.tool_calls.length) {
                /* We were forcing a name and it crashed. Probably the model
                 * cannot be forced to call a tool. Use a default name and move
                 * on. */
                conv.name = conv.name || "Untitled chat";
                dispatch("conversation.name", { conv });
                msg.role = "tool"; // So that it will still complete
                msg.kail_hidden = true;
            }
        }
        await convPush(conv, msg);
        if (box)
            box.box.remove();
        if (currentConversation === conv) {
            const box = mkMsgBox(conv, msg);
            await box.load;
            messages.scrollTop = messages.scrollHeight;
        }
        return true;
    }
    return false;
}

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
const attachments = [];
inputAttachBtn.onchange = (_) => {
    for (const file of Array.from(inputAttachBtn.files)) {
        const rdr = new FileReader();
        rdr.onload = (_) => {
            attachments.push(rdr.result);
            renderAttachments();
        };
        rdr.readAsDataURL(file);
    }
    inputAttachBtn.value = "";
};
inputMessage.onpaste = ev => {
    var _a;
    const items = (_a = ev.clipboardData) === null || _a === void 0 ? void 0 : _a.items;
    if (!items)
        return;
    let p = Promise.all([]);
    for (const item of items) {
        if (item.type.startsWith("image/") ||
            item.type.startsWith("audio/") ||
            item.type.startsWith("video/")) {
            ev.preventDefault();
            const file = item.getAsFile();
            p = p.then(() => {
                const rdr = new FileReader();
                const ret = new Promise(res => {
                    rdr.onload = () => {
                        attachments.push(rdr.result);
                        res(null);
                    };
                });
                rdr.readAsDataURL(file);
                return ret;
            });
        }
    }
    p.then(renderAttachments);
};
/**
 * Render the attachment thumbnails in the input area.
 */
function renderAttachments() {
    inputAttachments.innerHTML = "";
    attachments.forEach((data, idx) => {
        const box = dce("div");
        box.className = "attachment-thumb";
        if (/^data:audio/.test(data)) {
            const disp = dce("audio");
            disp.controls = true;
            disp.src = data;
            box.appendChild(disp);
        }
        else if (/^data:video/.test(data)) {
            const disp = dce("video");
            disp.controls = true;
            disp.src = data;
            box.appendChild(disp);
        }
        else {
            // Assume image
            const disp = dce("img");
            disp.src = data;
            disp.alt = "attachment";
            box.appendChild(disp);
        }
        const close = dce("button");
        close.className = "attachment-remove";
        close.onclick = () => {
            attachments.splice(idx, 1);
            renderAttachments();
        };
        close.innerText = "✕";
        box.appendChild(close);
        inputAttachments.appendChild(box);
    });
    inputAttachments.classList.toggle("has-items", attachments.length > 0);
}
/**
 * Send the current input message.
 */
async function sendMessage() {
    const conv = currentConversation;
    if (conv.inProgress) {
        // Can't send a message while another message is in progress
        return;
    }
    const text = inputMessage.value.trim();
    inputMessage.value = "";
    // Build the message content
    const content = [];
    while (attachments.length) {
        const data = attachments.shift();
        if (/^data:audio/.test(data)) {
            content.push({
                type: "input_audio",
                input_audio: { url: data }
            });
        }
        else if (/^data:video/.test(data)) {
            content.push({
                type: "input_video",
                input_video: { url: data }
            });
        }
        else {
            // Assume image
            content.push({
                type: "image_url",
                image_url: { url: data }
            });
        }
    }
    renderAttachments();
    const textContent = {
        type: "text",
        text
    };
    content.push(textContent);
    const msg = {
        role: inputPostAs,
        content: content
    };
    // Handle special content
    if (inputPostAs === "assistant") {
        // Can include thought
        const parts = /^\s*<think>([\s\S]*)<\/think>\s*([\s\S]*)/.exec(text);
        if (parts) {
            msg.reasoning_content = parts[1];
            textContent.text = parts[2];
        }
    }
    else if (inputPostAs === "tool") {
        // Can include the ID
        const parts = /^\s*<id>([\s\S]*)<\/id>\s*([\s\S]*)/.exec(text);
        if (parts) {
            msg.tool_call_id = parts[1];
            textContent.text = parts[2];
        }
    }
    // Simple case
    if (msg.content.length === 1) {
        msg.content = content[0].text;
    }
    inputPostAsBtns.user.click();
    inputAutoResize();
    await convPush(conv, msg);
    const box = mkMsgBox(conv, msg);
    await box.load;
    messages.scrollTop = messages.scrollHeight;
    await complete(conv);
}
inputMessage.onkeydown = function (ev) {
    if (ev.key === "Enter" && !ev.shiftKey) {
        // Send message
        ev.preventDefault();
        sendMessage();
    }
};
inputSendBtn.onclick = sendMessage;
/**
 * Download a message as a file.
 * @param conv  Conversation the message belongs to
 * @param msg  Message to download
 * @param json  Whether to download as JSON (true) or plain text (false)
 */
function downloadMessage(conv, msg, json) {
    const name = `${conv.id}-${conv.messages.indexOf(msg)}.${json ? "json" : "txt"}`;
    let data;
    if (json) {
        data = JSON.stringify(msg, null, 2);
    }
    else {
        data = "";
        if (msg.reasoning_content)
            data += `<think>\n${msg.reasoning_content}\n</think>\n`;
        if (msg.tool_call_id)
            data += `<id>${msg.tool_call_id}</id>\n`;
        if (typeof msg.content === "string") {
            data += msg.content;
        }
        else {
            for (const part of msg.content) {
                if (part.type !== "text")
                    continue;
                data += part.text;
            }
        }
        if (msg.tool_calls) {
            for (const tool of msg.tool_calls) {
                data += `\n<tool>${tool.function.name}(${tool.function.arguments})</tool>`;
            }
        }
    }
    const file = new File([
        data
    ], name, {
        type: "application/json"
    });
    const url = URL.createObjectURL(file);
    const a = dce("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
}
events.addEventListener("click-msg-dl", (ev) => {
    downloadMessage(ev.detail.conv, ev.detail.msg, false);
});
events.addEventListener("click-msg-dl-json", (ev) => {
    downloadMessage(ev.detail.conv, ev.detail.msg, true);
});
/**
 * Edit a message, replacing its content with an editable textarea.
 * @param conv  Conversation the message belongs to
 * @param msg  Message to edit
 * @param box  Message box to replace with editor
 * @param json  Whether to edit as JSON (true) or plain text (false)
 */
function editMessage(conv, msg, box, json) {
    box.body.innerHTML = "";
    box.action.style.display = "none";
    const editArea = dce("textarea");
    editArea.className = "msg-edit-area";
    box.body.appendChild(editArea);
    // Set value one way or the other
    if (json) {
        editArea.value = JSON.stringify(msg, null, 2);
    }
    else {
        let value = "";
        if (msg.reasoning_content)
            value += `<think>\n${msg.reasoning_content}\n</think>\n`;
        if (msg.tool_call_id)
            value += `<id>${msg.tool_call_id}</id>\n`;
        if (typeof msg.content === "string") {
            value += msg.content;
        }
        else {
            for (const part of msg.content) {
                if (part.type !== "text")
                    continue;
                value += part.text;
            }
        }
        if (msg.tool_calls) {
            for (const tool of msg.tool_calls)
                value += `\n<tool>\n${JSON.stringify(tool, null, 2)}\n</tool>`;
        }
        editArea.value = value;
    }
    const editActions = dce("div");
    editActions.className = "msg-edit-actions";
    editActions.innerHTML =
        `<button class="edit-confirm-btn">Save</button>
        <button class="edit-cancel-btn">Cancel</button>`;
    box.body.appendChild(editActions);
    const ok = editActions.children[0];
    const cancel = editActions.children[1];
    // Generic function to finalize a change
    function finalize() {
        mkMsgBox(conv, msg, {
            box: box.box
        });
    }
    cancel.onclick = finalize;
    async function save() {
        finalize();
        await convPush(conv, null);
        await complete(conv);
    }
    // Set OK one way or the other
    if (json) {
        ok.onclick = () => {
            try {
                const msg2 = JSON.parse(editArea.value);
                if (typeof msg2.role !== "string")
                    throw Error("msg.role must be a string");
                msg.role = msg2.role;
                if (typeof msg2.reasoning_content !== "undefined") {
                    if (typeof msg2.reasoning_content !== "string")
                        throw Error("msg.reasoning_content must be a string if present");
                    msg.reasoning_content = msg2.reasoning_content;
                }
                else {
                    delete msg.reasoning_content;
                }
                if (typeof msg2.content !== "string" &&
                    !(msg2.content instanceof Array)) {
                    throw Error("msg.content must be a string or array");
                }
                msg.content = msg2.content;
                if (typeof msg2.tool_calls !== "undefined") {
                    if (!(msg2.tool_calls instanceof Array))
                        throw Error("msg.tool_calls must be an array if present");
                    msg.tool_calls = msg2.tool_calls;
                }
                else {
                    delete msg.tool_calls;
                }
                if (typeof msg2.tool_call_id !== "undefined") {
                    if (typeof msg2.tool_call_id !== "string")
                        throw Error("msg.tool_call_id must be a string if present");
                    msg.tool_call_id = msg2.tool_call_id;
                }
                else {
                    delete msg.tool_call_id;
                }
                save();
            }
            catch (ex) {
                alert(ex + "");
            }
        };
    }
    else { // !json
        ok.onclick = () => {
            try {
                let content = editArea.value;
                // Reasoning
                {
                    const parts = /^\s*<think>([\s\S]*)<\/think>([\s\S]*)/.exec(content);
                    if (parts) {
                        msg.reasoning_content = parts[1].trim();
                        content = parts[2].trim();
                    }
                    else {
                        delete msg.reasoning_content;
                    }
                }
                // Tool ID
                {
                    const parts = /^\s*<id>([\s\S]*)<\/id>([\s\S]*)/.exec(content);
                    if (parts) {
                        msg.tool_call_id = parts[1].trim();
                        content = parts[2].trim();
                    }
                    else {
                        delete msg.tool_call_id;
                    }
                }
                // Tool calls
                {
                    const parts = content.split("<tool>");
                    if (parts.length > 1) {
                        content = parts.shift().trim();
                        msg.tool_calls = [];
                        for (const part of parts) {
                            const parts = /^([\s\S]*)<\/tool>/.exec(part);
                            const call = JSON.parse(parts ? parts[1] : part);
                            msg.tool_calls.push(call);
                        }
                    }
                    else {
                        delete msg.tool_calls;
                    }
                }
                // The actual content
                if (typeof msg.content === "string") {
                    msg.content = content;
                }
                else {
                    for (const part of msg.content) {
                        if (part.type === "text") {
                            part.text = content;
                            break;
                        }
                    }
                }
                save();
            }
            catch (ex) {
                alert(ex + "");
            }
        };
    }
}
events.addEventListener("click-msg-edit", (ev) => {
    editMessage(ev.detail.conv, ev.detail.msg, ev.detail.box, false);
});
events.addEventListener("click-msg-edit-json", (ev) => {
    editMessage(ev.detail.conv, ev.detail.msg, ev.detail.box, true);
});
/**
 * Change the hidden state of a message.
 * @param conv  Conversation the message belongs to
 * @param msg  The message to hide/unhide
 * @param box  Message box to reformat
 */
async function toggleMessageHidden(conv, msg, box) {
    if (msg.kail_hidden)
        delete msg.kail_hidden;
    else
        msg.kail_hidden = true;
    mkMsgBox(conv, msg, { box: box.box });
    await convPush(conv, null);
}
events.addEventListener("click-msg-hidden-toggle", (ev) => {
    toggleMessageHidden(ev.detail.conv, ev.detail.msg, ev.detail.box);
});
/**
 * Delete a message, and possibly all messages after it.
 * @param conv  Conversation the message belongs to
 * @param msg  Message to delete
 * @param box  Message box to remove
 * @param trunc  Whether to truncate (delete message and all after) or just delete this message
 */
async function deleteMessage(conv, msg, box, trunc) {
    const yes = confirm(`Are you sure? This message${trunc ? " and all later messages" : ""} will be deleted.`);
    if (!yes)
        return;
    const msgIdx = conv.messages.indexOf(msg);
    const boxIdx = Array.from(messages.children).indexOf(box.box);
    if (msgIdx < 0 || boxIdx < 0)
        return;
    if (trunc) {
        conv.messages.splice(msgIdx, 1 / 0);
        for (let bi = messages.children.length - 1; bi >= boxIdx; bi--)
            messages.children[bi].remove();
    }
    else {
        conv.messages.splice(msgIdx, 1);
        box.box.remove();
    }
    await convPush(conv, null);
    await complete(conv);
}
events.addEventListener("click-msg-del", (ev) => {
    deleteMessage(ev.detail.conv, ev.detail.msg, ev.detail.box, false);
});
events.addEventListener("click-msg-trunc", (ev) => {
    deleteMessage(ev.detail.conv, ev.detail.msg, ev.detail.box, true);
});

/*
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
/**
 * Tool function to set the name of the current conversation.
 * @param chat  Conversation to rename
 * @param args  JSON string with "name" property
 * @returns Empty string on success
 */
async function set_chat_name(chat, args) {
    const obj = JSON.parse(args);
    chat.name = obj.name;
    dispatch("conversation.name", { conv: chat });
    return `Chat name set to ${JSON.stringify(chat.name)}`;
}
KAIL.registerToolGroup("kail", "KAIL");
KAIL.registerTool("kail", {
    name: "set_chat_name",
    enabled: true,
    function: set_chat_name,
    schema: {
        type: "function",
        function: {
            name: "set_chat_name",
            description: "Set the name of the current conversation. You should do this at least once before your first response to the user, and are free to do it at any time if the previous name of the chat is no longer suitable.",
            parameters: {
                type: "object",
                properties: {
                    name: {
                        type: "string",
                        description: "The name for the chat"
                    }
                },
                required: ["name"]
            },
            strict: true
        }
    }
});

/*!
 * Copyright (c) 2026 Yahweasel
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED “AS IS” AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
 * SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
 * OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
 * CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
// Load any plugins
{
    const f = await fetch("/plugins");
    const plugins = await f.json();
    for (const plugin of plugins) {
        try {
            await import(`/plugins/${plugin}.mjs`);
        }
        catch (ex) {
            console.error(`Failed to load plugin ${plugin}: ${ex}`);
        }
    }
}
