import type * as iface from "../client/iface";
import * as proc from "../client/proc";

declare let KAIL: iface.KAIL;

/**
 * Cached approximate system message sizes for models.
 */
const systemSize: Record<string, number> = Object.create(null);

/**
 * Helper function to make the request for the context size of a message.
 */
async function contextSize(msg: iface.Message) {
    const messages = [msg];
    let hasTools: string[] = [];
    if (typeof msg.content !== "string") {
        for (const part of msg.content) {
            if (part.type === "tool_use") {
                hasTools.push(part.id);
                break;
            }
        }
    }
    for (const tool of hasTools) {
        messages.push({
            role: "tool",
            tool_call_id: tool,
            content: ""
        });
    }

    const f = await fetch(`${KAIL.host}/v1/messages/count_tokens`, {
        method: "POST",
        headers: {
            "content-type": "application/json"
        },
        body: JSON.stringify({
            model: KAIL.model,
            messages
        })
    });
    const ret = await f.json();
    return ret.input_tokens || 0;
}

/**
 * Our turn function tags and annotates every message with its context size,
 * while also adding our total size pseudo messages.
 */
async function turn(conv: iface.Conversation): Promise<iface.ToolTurnAction | null> {
    let total = 0;
    let turnTotal = 0;
    let turnTools = 0;
    let changed = false;
    for (let idx = 0; idx < conv.messages.length; idx++) {
        const msg = conv.messages[idx];
        if (msg.kail_hidden) {
            if (msg._meta && msg._meta.tokens) {
                /*
                conv.messages.splice(idx, 1);
                idx--;
                changed = true;
                */
                turnTools = 0;
            }
            continue;
        }

        /*
        if (msg._meta) {
            delete msg._meta;
            changed = true;
        }
        continue;
        */

        const amsg = proc.dataFixup([msg], "anthropic")[0];
        let report = false;

        if (
            !msg._meta || !msg._meta.tokens ||
            typeof msg._meta.tokens.tokens !== "number"
        ) {
            msg._meta = msg._meta || {};
            msg._meta.tokens = msg._meta.tokens || {};
            msg._meta.tokens.tokens = await contextSize(amsg);
            report = true;
        }

        const tokens = msg._meta.tokens.tokens;
        total += tokens;
        turnTotal += tokens;

        // Don't interrupt turns
        if (msg.role === "tool") {
            turnTools--;
        } else {
            turnTools = 0;
            if (typeof amsg.content !== "string") {
                for (const part of amsg.content) {
                    if (part.type === "tool_use")
                        turnTools++;
                }
            }
        }

        if (turnTools <= 0) {
            if (report) {
                // Add our meta message
                const meta: iface.Message = {
                    role: (msg.role === "tool") ? "user" : msg.role,
                    kail_hidden: true,
                    _meta: {tokens: {report: true}},
                    content: `### TOKENS\n${turnTotal} this turn.\n${total} total.`
                };
                conv.messages.splice(idx + 1, 0, meta);
                if (KAIL.cliConfig)
                    console.log(meta.content);
                changed = true;
            }
            turnTotal = 0;
        }
    }

    return {
        changedHistory: changed,
        redoTurn: changed
    };
}

const tokenct_turn_tool: iface.Tool = {
    name: "tokenct_turn",
    enabled: true,
    turn,
    schema: null
};

KAIL.registerToolGroup("tokenct", "Token counting");
KAIL.registerTool("tokenct", tokenct_turn_tool);
