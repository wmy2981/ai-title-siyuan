import {afterEach, describe, expect, it} from "vitest";
import {Dialog, setMobileSheetDialog} from "./stubs/siyuan";
import {openDialog} from "../src/ui/dialog";

/**
 * 宿主自思源 3.9.0 起导出底部抽屉接口（siyuan-note/siyuan#21987），更早的宿主没有。
 * 运行时符号由宿主注入，这里只验证两条路径各走各的，DOM 部分留给在思源里加载验证。
 */
describe("openDialog（适配移动端底部抽屉，旧宿主回退 Dialog）", () => {
    afterEach(() => {
        setMobileSheetDialog(undefined);
    });

    it("宿主没有导出抽屉接口时回退到普通 Dialog", () => {
        const options = {title: "t", content: "c"};
        const dialog = openDialog(options);
        expect(dialog).toBeInstanceOf(Dialog);
        expect((dialog as unknown as {options: unknown}).options).toBe(options);
    });

    it("宿主导出抽屉接口时交给宿主打开", () => {
        const seen: unknown[] = [];
        const sheet = new Dialog({});
        setMobileSheetDialog((options) => {
            seen.push(options);
            return sheet;
        });

        const options = {title: "t", content: "c"};
        expect(openDialog(options)).toBe(sheet);
        expect(seen).toEqual([options]);
    });
});
