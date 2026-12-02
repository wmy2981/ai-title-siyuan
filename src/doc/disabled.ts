/**
 * 按笔记本 ID 或文档 ID 禁用标题生成（#52）。
 *
 * 在导出正文、读取图片 OCR / 目录及发起任何模型请求之前调用 `/api/filetree/getPathByID`，
 * 取回文档的所属笔记本（`notebook`）与存储路径（`path`，含所有祖先文档 ID 及自身 ID）。
 *
 * 零发送保障：只要禁用列表非空且命中规则，或查询路径/笔记本失败（Fail-closed），
 * 立即拦截该文档，不导出正文、不发送任何内容给模型。
 */
import {fetchSyncPost} from "siyuan";
import {debug, debugError} from "../core/debug";

export type DisabledMatchType = "notebook" | "document" | "ancestor" | "lookupFailed";

export interface DisabledCheckResult {
    disabled: boolean;
    matchType?: DisabledMatchType;
    /** 实际命中的禁用 ID（笔记本 ID、文档自身 ID 或祖先文档 ID）。 */
    matchedId?: string;
    notebook?: string;
    path?: string;
    /** 仅在查询路径/笔记本失败（Fail-closed）时存在，供调试与提示区分。 */
    message?: string;
}

interface GetPathByIDResponse {
    code?: number;
    msg?: string;
    data?: {
        notebook?: unknown;
        path?: unknown;
    };
}

/**
 * 从思源存储路径（如 `/<ancestorId>/.../<docId>.sy`）中提取按层级排列的文档 ID 列表。
 */
export function extractPathDocIds(docPath: string): string[] {
    const ids: string[] = [];
    for (const rawSegment of docPath.split(/[/\\]+/)) {
        const segment = rawSegment.trim().replace(/\.sy$/i, "").trim();
        if (segment !== "") {
            ids.push(segment);
        }
    }
    return ids;
}

/**
 * 纯匹配逻辑：判断文档所属笔记本或路径中的任一文档 ID 是否命中禁用集合。
 */
export function matchDisabledScope(
    docId: string,
    notebook: string,
    docPath: string,
    disabledSet: ReadonlySet<string>,
): DisabledCheckResult {
    const trimmedNotebook = notebook.trim();
    if (trimmedNotebook !== "" && disabledSet.has(trimmedNotebook)) {
        return {
            disabled: true,
            matchType: "notebook",
            matchedId: trimmedNotebook,
            notebook: trimmedNotebook,
            path: docPath,
        };
    }

    const pathDocIds = extractPathDocIds(docPath);
    for (const segmentId of pathDocIds) {
        if (disabledSet.has(segmentId)) {
            return {
                disabled: true,
                matchType: segmentId === docId ? "document" : "ancestor",
                matchedId: segmentId,
                notebook: trimmedNotebook,
                path: docPath,
            };
        }
    }

    if (disabledSet.has(docId)) {
        return {
            disabled: true,
            matchType: "document",
            matchedId: docId,
            notebook: trimmedNotebook,
            path: docPath,
        };
    }

    return {
        disabled: false,
        notebook: trimmedNotebook,
        path: docPath,
    };
}

/**
 * 检查单篇文档是否处于禁用范围内。
 *
 * - 禁用集合为空时直接放行，不额外请求内核。
 * - 禁用集合非空时，先查询 `/api/filetree/getPathByID`；接口异常、返回错误码或字段缺失时
 *   按保守兜底（Fail-closed）拦截，宁可不生成也不冒险把隐私笔记发给模型。
 */
export async function checkDocDisabled(
    docId: string,
    disabledSet: ReadonlySet<string>,
): Promise<DisabledCheckResult> {
    if (disabledSet.size === 0) {
        return {disabled: false};
    }

    const fallbackOnLookupFailure = (
        message: string,
        notebook?: string,
        docPath?: string,
    ): DisabledCheckResult => {
        if (disabledSet.has(docId)) {
            debug(`Disabled check blocked note ${docId}: matched document ID "${docId}" (getPathByID unavailable: ${message})`);
            return {
                disabled: true,
                matchType: "document",
                matchedId: docId,
                notebook,
                path: docPath,
            };
        }
        return {
            disabled: true,
            matchType: "lookupFailed",
            notebook,
            path: docPath,
            message,
        };
    };

    let response: GetPathByIDResponse;
    try {
        response = (await fetchSyncPost("/api/filetree/getPathByID", {id: docId})) as GetPathByIDResponse;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        debugError(`Disabled check failed (fail-closed) for note ${docId}: ${message}`, error);
        return fallbackOnLookupFailure(message);
    }

    if (!response || response.code !== 0) {
        const message = response?.msg || `getPathByID returned code ${response?.code ?? "unknown"}`;
        debug(`Disabled check failed (fail-closed) for note ${docId}: ${message}`);
        return fallbackOnLookupFailure(message);
    }

    const notebook = typeof response.data?.notebook === "string" ? response.data.notebook.trim() : "";
    const docPath = typeof response.data?.path === "string" ? response.data.path.trim() : "";
    if (notebook === "" || docPath === "" || extractPathDocIds(docPath).length === 0) {
        const message = `Invalid getPathByID payload for note ${docId}`;
        debug(`Disabled check failed (fail-closed) for note ${docId}: ${message}`);
        return fallbackOnLookupFailure(message, notebook || undefined, docPath || undefined);
    }

    const matched = matchDisabledScope(docId, notebook, docPath, disabledSet);
    if (matched.disabled) {
        const kind = matched.matchType === "notebook"
            ? "notebook ID"
            : matched.matchType === "ancestor"
                ? "ancestor document ID"
                : "document ID";
        debug(
            `Disabled check blocked note ${docId}: notebook="${notebook}", path="${docPath}", ` +
            `matched ${kind} "${matched.matchedId}"`,
        );
    } else {
        debug(`Disabled check passed for note ${docId}: notebook="${notebook}", path="${docPath}"`);
    }
    return matched;
}
