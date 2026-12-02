import {beforeEach, describe, expect, it} from "vitest";
import {
    DEFAULT_SETTINGS,
    PROTOCOL_CHAT_COMPLETIONS,
    type ApiSettings,
    type BehaviorSettings,
} from "../src/core/config";
import {checkDocDisabled, extractPathDocIds, matchDisabledScope} from "../src/doc/disabled";
import {generateTitles, regenerateTitle} from "../src/title/pipeline";
import {setFetchSyncPost} from "./stubs/siyuan";

describe("extractPathDocIds 与 matchDisabledScope（#52）", () => {
    it("解析根目录与多级子文档的存储路径", () => {
        expect(extractPathDocIds("/20260101000000-doc1.sy")).toEqual(["20260101000000-doc1"]);
        expect(extractPathDocIds("/20260101000000-root/20260101000001-mid/20260101000002-leaf.sy")).toEqual([
            "20260101000000-root",
            "20260101000001-mid",
            "20260101000002-leaf",
        ]);
        expect(extractPathDocIds("  /20260101000000-doc1.SY  ")).toEqual(["20260101000000-doc1"]);
        expect(extractPathDocIds("")).toEqual([]);
        expect(extractPathDocIds("/")).toEqual([]);
    });

    it("命中笔记本 ID 时禁用该笔记本下任意文档", () => {
        const disabled = new Set(["20260101000000-boxA"]);
        const res = matchDisabledScope(
            "20260101000002-leaf",
            "20260101000000-boxA",
            "/20260101000001-parent/20260101000002-leaf.sy",
            disabled,
        );
        expect(res).toEqual({
            disabled: true,
            matchType: "notebook",
            matchedId: "20260101000000-boxA",
            notebook: "20260101000000-boxA",
            path: "/20260101000001-parent/20260101000002-leaf.sy",
        });
    });

    it("命中文档自身 ID 时判定为 document", () => {
        const disabled = new Set(["20260101000002-leaf"]);
        const res = matchDisabledScope(
            "20260101000002-leaf",
            "20260101000000-boxA",
            "/20260101000001-parent/20260101000002-leaf.sy",
            disabled,
        );
        expect(res).toEqual({
            disabled: true,
            matchType: "document",
            matchedId: "20260101000002-leaf",
            notebook: "20260101000000-boxA",
            path: "/20260101000001-parent/20260101000002-leaf.sy",
        });
    });

    it("命中父文档或更上层祖先文档 ID 时判定为 ancestor", () => {
        const disabled = new Set(["20260101000001-root"]);
        const res = matchDisabledScope(
            "20260101000003-grandchild",
            "20260101000000-boxA",
            "/20260101000001-root/20260101000002-child/20260101000003-grandchild.sy",
            disabled,
        );
        expect(res).toEqual({
            disabled: true,
            matchType: "ancestor",
            matchedId: "20260101000001-root",
            notebook: "20260101000000-boxA",
            path: "/20260101000001-root/20260101000002-child/20260101000003-grandchild.sy",
        });
    });

    it("同笔记本下的兄弟文档不受其他文档 ID 影响", () => {
        const disabled = new Set(["20260101000001-other"]);
        const res = matchDisabledScope(
            "20260101000002-sibling",
            "20260101000000-boxA",
            "/20260101000002-sibling.sy",
            disabled,
        );
        expect(res.disabled).toBe(false);
        expect(res.matchedId).toBeUndefined();
    });

    it("兼容反斜杠路径、区分大小写并在 path 缺失自身 ID 时仍兜底匹配 docId", () => {
        expect(extractPathDocIds("\\20260101000001-root\\20260101000002-leaf.sy")).toEqual([
            "20260101000001-root",
            "20260101000002-leaf",
        ]);
        const caseMismatch = matchDisabledScope(
            "20260101000002-leaf",
            "20260101000000-boxa",
            "/20260101000002-leaf.sy",
            new Set(["20260101000000-BOXA"]),
        );
        expect(caseMismatch.disabled).toBe(false);

        const selfFallback = matchDisabledScope(
            "20260101000002-leaf",
            "20260101000000-boxA",
            "/20260101000001-other.sy",
            new Set(["20260101000002-leaf"]),
        );
        expect(selfFallback.disabled).toBe(true);
        expect(selfFallback.matchType).toBe("document");
        expect(selfFallback.matchedId).toBe("20260101000002-leaf");
    });
});

describe("checkDocDisabled（#52 含 Fail-closed 兜底）", () => {
    it("禁用列表为空时直接放行，不请求 getPathByID", async () => {
        let called = false;
        setFetchSyncPost(() => {
            called = true;
            return Promise.reject(new Error("should not be called"));
        });
        const res = await checkDocDisabled("20260101000001-doc", new Set());
        expect(res.disabled).toBe(false);
        expect(called).toBe(false);
    });

    it("getPathByID 抛错时保守拦截（Fail-closed），若 docId 直接命中则标记为 document", async () => {
        setFetchSyncPost(() => Promise.reject(new Error("kernel offline")));
        const res = await checkDocDisabled("20260101000001-doc", new Set(["20260101000000-box"]));
        expect(res.disabled).toBe(true);
        expect(res.matchType).toBe("lookupFailed");
        expect(res.message).toContain("kernel offline");

        const direct = await checkDocDisabled("20260101000001-doc", new Set(["20260101000001-doc"]));
        expect(direct.disabled).toBe(true);
        expect(direct.matchType).toBe("document");
        expect(direct.matchedId).toBe("20260101000001-doc");
        expect(direct.message).toBeUndefined();
    });

    it("getPathByID 返回非 0 错误码或缺失关键字段时保守拦截（Fail-closed）", async () => {
        const badResponses: unknown[] = [
            {code: -1, msg: "not found"},
            {code: 0, msg: "", data: {}},
            {code: 0, msg: "", data: {notebook: "", path: "/20260101000001-doc.sy"}},
            {code: 0, msg: "", data: {notebook: "20260101000000-box", path: ""}},
            {code: 0, msg: "", data: {notebook: "20260101000000-box", path: "/"}},
        ];
        for (const payload of badResponses) {
            setFetchSyncPost(() => Promise.resolve(payload));
            const res = await checkDocDisabled("20260101000001-doc", new Set(["20260101000000-box"]));
            expect(res.disabled).toBe(true);
            expect(res.matchType).toBe("lookupFailed");
        }
    });
});

describe("generateTitles（#52 禁用零发送保障）", () => {
    const api: ApiSettings = {
        ...DEFAULT_SETTINGS.api,
        protocol: PROTOCOL_CHAT_COMPLETIONS,
        baseURL: "https://example.com/v1",
        apiKey: "test-key",
        model: "gpt-4o-mini",
    };

    const behavior: BehaviorSettings = {
        ...DEFAULT_SETTINGS.behavior,
        batchSize: 10,
        concurrency: 2,
        includeTitle: false,
        tocMode: "never",
    };

    let requestedUrls: {url: string; data: unknown}[];

    beforeEach(() => {
        requestedUrls = [];
    });

    it("全部命中禁用时既不导出正文/OCR/目录，也不调用模型接口", async () => {
        setFetchSyncPost((url, data) => {
            requestedUrls.push({url, data});
            if (url === "/api/filetree/getPathByID") {
                const id = (data as {id: string}).id;
                if (id === "doc-in-box") {
                    return Promise.resolve({code: 0, msg: "", data: {notebook: "box-disabled", path: "/doc-in-box.sy"}});
                }
                if (id === "doc-child") {
                    return Promise.resolve({code: 0, msg: "", data: {notebook: "box-ok", path: "/doc-parent/doc-child.sy"}});
                }
                // doc-fail 模拟接口失败，验证 Fail-closed
                return Promise.resolve({code: -1, msg: "lookup failed"});
            }
            return Promise.reject(new Error(`unexpected request: ${url}`));
        });

        const outcome = await generateTitles({
            ids: ["doc-in-box", "doc-child", "doc-fail"],
            api,
            behavior,
            extension: {
                ...DEFAULT_SETTINGS.extension,
                includeImageOcr: true,
                disabledIds: "  box-disabled \n\n doc-parent \n box-disabled ",
            },
        });

        expect(outcome.batchErrors).toEqual([]);
        expect(outcome.results).toEqual([
            {id: "doc-in-box", reason: "disabled", message: undefined},
            {id: "doc-child", reason: "disabled", message: undefined},
            {id: "doc-fail", reason: "disabled", message: "lookup failed"},
        ]);
        // 只调用了 getPathByID，完全没有导出正文、读取 OCR/目录或转发模型请求
        expect(requestedUrls.every((req) => req.url === "/api/filetree/getPathByID")).toBe(true);
    });

    it("混合批量请求中仅将未禁用文档发送给模型，并按传入顺序返回结果", async () => {
        let modelPayloadText = "";
        setFetchSyncPost((url, data) => {
            requestedUrls.push({url, data});
            if (url === "/api/filetree/getPathByID") {
                const id = (data as {id: string}).id;
                if (id === "doc-secret") {
                    return Promise.resolve({code: 0, msg: "", data: {notebook: "box-private", path: "/doc-secret.sy"}});
                }
                return Promise.resolve({code: 0, msg: "", data: {notebook: "box-public", path: `/${id}.sy`}});
            }
            if (url === "/api/export/exportMdContent") {
                const id = (data as {id: string}).id;
                if (id === "doc-secret") {
                    throw new Error("must not export disabled doc");
                }
                return Promise.resolve({code: 0, msg: "", data: {hPath: `/${id}`, content: `Body of ${id}`}});
            }
            if (url === "/api/network/forwardProxy") {
                const req = data as {payload?: unknown};
                modelPayloadText = typeof req.payload === "string" ? req.payload : JSON.stringify(req.payload ?? "");
                return Promise.resolve({
                    code: 0,
                    msg: "",
                    data: {
                        status: 200,
                        body: JSON.stringify({
                            choices: [{message: {content: JSON.stringify({"doc-a": "Title A", "doc-b": "Title B"})}}],
                        }),
                    },
                });
            }
            return Promise.reject(new Error(`unexpected request: ${url}`));
        });

        const outcome = await generateTitles({
            ids: ["doc-a", "doc-secret", "doc-b"],
            api,
            behavior,
            extension: {
                ...DEFAULT_SETTINGS.extension,
                disabledIds: "box-private",
            },
        });

        expect(outcome.batchErrors).toEqual([]);
        expect(outcome.results).toEqual([
            {id: "doc-a", title: "Title A"},
            {id: "doc-secret", reason: "disabled", message: undefined},
            {id: "doc-b", title: "Title B"},
        ]);
        expect(modelPayloadText).toContain("Body of doc-a");
        expect(modelPayloadText).toContain("Body of doc-b");
        expect(modelPayloadText).not.toContain("doc-secret");
    });

    it("regenerateTitle 同样遵守禁用规则与 Fail-closed 零发送保障", async () => {
        setFetchSyncPost((url, data) => {
            requestedUrls.push({url, data});
            if (url === "/api/filetree/getPathByID") {
                const id = (data as {id: string}).id;
                if (id === "doc-blocked") {
                    return Promise.resolve({code: 0, msg: "", data: {notebook: "box-private", path: "/doc-blocked.sy"}});
                }
                return Promise.resolve({code: -1, msg: "kernel busy"});
            }
            return Promise.reject(new Error(`unexpected request: ${url}`));
        });

        const blocked = await regenerateTitle("doc-blocked", api, behavior, {
            ...DEFAULT_SETTINGS.extension,
            disabledIds: "box-private",
        });
        expect(blocked).toEqual({id: "doc-blocked", reason: "disabled", message: undefined});

        const failClosed = await regenerateTitle("doc-unknown", api, behavior, {
            ...DEFAULT_SETTINGS.extension,
            disabledIds: "box-private",
        });
        expect(failClosed).toEqual({id: "doc-unknown", reason: "disabled", message: "kernel busy"});
        expect(requestedUrls.every((req) => req.url === "/api/filetree/getPathByID")).toBe(true);
    });
});
