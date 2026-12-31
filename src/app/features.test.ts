import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { Category } from "./actions/category.ts";
import { OpenLinkAction } from "./actions/help/open-link-action.ts";
import { brandActions } from "./brand/brand-actions.ts";
import { BrandLockup, BrandMark, BrandWordmark } from "./brand/brand-mark.tsx";
import { productName, resolveBranding, setActiveBranding } from "./brand/branding.ts";
import { IntroDialog } from "./brand/intro-dialog.ts";
import { brandVersionLine } from "./brand/version.ts";
import {
  ALL_FEATURES,
  APP_FEATURES,
  features,
  resetFeatures,
  resolveFeatures,
  setFeatures,
} from "./features.ts";
import { buildProperties } from "./inspector/inspector-sidebar.ts";
import { installFakeDom } from "./menus/testing/fake-dom.testing.ts";
import { buildRegistry, openStartDialogs, shouldOfferTouchLayout } from "./shell/bootstrap.ts";
import { Designer } from "./shell/designer.ts";
import { setLateModules } from "./shell/late.ts";
import { WelcomeScreenView } from "./welcome/welcome-screen-view.tsx";
import { RichTooltipContent } from "./widgets/rich-tooltip-view.tsx";

const indexHtml = fs.readFileSync(path.resolve(import.meta.dirname, "../../index.html"), "utf8");

function fakeClass(name: string) {
  return class {
    getId(): string {
      return name;
    }
    toString(): string {
      return `[Object ${name}]`;
    }
  };
}

afterEach(() => {
  resetFeatures();
  setLateModules({});
  setActiveBranding("classic");
});

describe("feature flags", () => {
  it("disables the configured pre-run features in APP_FEATURES and enables all in tests", () => {
    expect(APP_FEATURES).toEqual({
      pwaInstallDialog: false,
      introDialog: false,
      libraries: false,
      symbols: false,
      tooltipVideos: false,
      helpMenu: false,
      brandingQueryParam: false,
      appName: APP_FEATURES.appName,
      legacyIcon: true,
    });
    expect(typeof APP_FEATURES.appName).toBe("string");
    expect(features).toEqual(ALL_FEATURES);
  });

  it("parses VITE_FEATURE_* overrides cleanly", () => {
    const resolved = resolveFeatures(APP_FEATURES, {
      VITE_FEATURE_SYMBOLS: "true",
      VITE_FEATURE_HELP_MENU: "1",
      VITE_FEATURE_LIBRARIES: "0",
      VITE_FEATURE_TOOLTIP_VIDEOS: "not-a-bool",
      VITE_FEATURE_APP_NAME: "Vector Studio",
    });
    expect(resolved.symbols).toBe(true);
    expect(resolved.helpMenu).toBe(true);
    expect(resolved.libraries).toBe(false);
    expect(resolved.tooltipVideos).toBe(false);
    expect(resolved.appName).toBe("Vector Studio");
    expect(resolveFeatures(APP_FEATURES, { VITE_FEATURE_APP_NAME: "null" }).appName).toBeNull();
  });

  it("applies preferred appName across productName, version line, and index.html script", () => {
    setActiveBranding("next");
    setFeatures({ appName: "Custom Studio" });
    expect(productName()).toBe("Custom Studio");
    expect(brandVersionLine()).toContain("Custom Studio ");

    const match = /<script>([\s\S]*?)<\/script>/.exec(indexHtml);
    expect(match).not.toBeNull();
    const doc = {
      title: "Gravit Designer",
      documentElement: { setAttribute: () => undefined },
      head: { appendChild: () => undefined },
      createElement: () => ({ rel: "", href: "", id: "" }),
      querySelector: () => null,
    };
    const win = {
      location: { search: "" },
      __gdAppName: "Custom Studio",
      localStorage: { getItem: () => null, setItem: () => undefined },
    };
    new Function("window", "document", "URLSearchParams", match?.[1] as string)(
      win,
      doc,
      URLSearchParams,
    );
    expect(doc.title).toBe("Custom Studio");
  });

  it("uses legacy favicon and manifest when __gdLegacyIcon is true", () => {
    const resolved = resolveFeatures(ALL_FEATURES, { VITE_FEATURE_LEGACY_ICON: "true" });
    expect(resolved.legacyIcon).toBe(true);

    const match = /<script>([\s\S]*?)<\/script>/.exec(indexHtml);
    expect(match).not.toBeNull();
    const links: { rel: string; href: string }[] = [];
    const manifest = {
      href: "/manifest.json",
      setAttribute(name: string, value: string) {
        if (name === "href") this.href = value;
      },
    };
    const attrs: Record<string, string> = {};
    const doc = {
      title: "Gravit Designer",
      documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) },
      head: { appendChild: (l: { rel: string; href: string }) => links.push(l) },
      createElement: () => ({ rel: "", href: "", id: "" }),
      querySelector: (selector: string) => (selector === 'link[rel="manifest"]' ? manifest : null),
    };
    const win = {
      location: { search: "" },
      __gdLegacyIcon: true,
      localStorage: { getItem: () => null, setItem: () => undefined },
    };
    new Function("window", "document", "URLSearchParams", match?.[1] as string)(
      win,
      doc,
      URLSearchParams,
    );
    expect(attrs["data-legacy-icon"]).toBe("true");
    expect(links.some((l) => l.rel === "icon" && l.href === "/favicon.ico")).toBe(true);
    expect(manifest.href).toBe("/manifest.json");
    expect(indexHtml).toContain('html[data-branding="next"]:not([data-legacy-icon="true"])');
    expect(indexHtml).toContain('getAttribute("data-legacy-icon") === "true"');
  });

  it("switches BrandMark and BrandWordmark with legacyIcon and appName", () => {
    setFeatures({ legacyIcon: true, appName: "Gravit" });
    const markHtml = renderToStaticMarkup(createElement(BrandMark));
    expect(markHtml).not.toContain("<ellipse");
    expect(markHtml).toContain("<path");

    const wordHtml = renderToStaticMarkup(createElement(BrandWordmark));
    expect(wordHtml).toBe('<span class="gd-word" aria-label="Gravit"><b>Gravit</b></span>');
    expect(wordHtml).not.toContain("gd-next");

    setFeatures({ appName: "Gravit Designer" });
    const lockupHtml = renderToStaticMarkup(createElement(BrandLockup, { className: "x" }));
    expect(lockupHtml).toContain(
      '<span class="gd-word" aria-label="Gravit Designer"><b>Gravit</b><span> Designer</span></span>',
    );
    expect(lockupHtml).not.toContain("<ellipse");
  });

  it("gates the PWA install dialog and registration", () => {
    setFeatures({ pwaInstallDialog: false });
    const calls: string[] = [];
    openStartDialogs(
      {
        executeWhenReady: (fn) => fn(),
        showInstallPwaDialog: () => calls.push("opened"),
      },
      new URLSearchParams("?pwainstall"),
    );
    expect(calls).toEqual([]);

    setLateModules({
      "actions/file/install-to-desktop-action.ts": {
        InstallToDesktopAction: fakeClass("GInstallToDesktopAction"),
      },
    });
    expect(buildRegistry().actions).toEqual([]);
  });

  it("gates the intro dialog, startup touch prompt, and brand actions", () => {
    setActiveBranding("next");
    setFeatures({ introDialog: false, helpMenu: false });
    expect(IntroDialog.showOnFirstStart()).toBeNull();
    expect(brandActions()).toEqual([]);
    expect(
      shouldOfferTouchLayout({
        isTouchDevice: () => true,
        isTouchEnabled: () => false,
      }),
    ).toBe(false);

    setFeatures({ introDialog: true });
    expect(
      shouldOfferTouchLayout({
        isTouchDevice: () => true,
        isTouchEnabled: () => false,
      }),
    ).toBe(true);
  });

  it("gates Libraries and Symbols sidebars, actions, and SymbolProperties", () => {
    setFeatures({ libraries: false, symbols: false });
    setLateModules({
      "actions/modify/create-symbol-action.ts": { CreateSymbolAction: fakeClass("create") },
      "actions/modify/detach-symbol-action.ts": { DetachSymbolAction: fakeClass("detach") },
      "actions/modify/reset-instance-action.ts": { ResetInstanceAction: fakeClass("reset") },
      "actions/view/show-symbol-labels-action.ts": { ShowSymbolLabelsAction: fakeClass("labels") },
      "inspector/symbol-properties.ts": { SymbolProperties: fakeClass("GSymbolProperties") },
    });
    const registry = buildRegistry();
    expect(registry.sidebars.map((s) => s.getId())).toEqual(["inspector", "outline"]);
    expect(registry.actions).toEqual([]);
    expect(buildProperties()).toEqual([]);
  });

  it("omits rich tooltip video markup when tooltipVideos is false", () => {
    setFeatures({ tooltipVideos: false });
    const html = renderToStaticMarkup(
      createElement(RichTooltipContent, {
        title: "Rectangle",
        isPro: false,
        shortcut: ["R"],
        video: "http://localhost/rich-tooltip-video/Rectangle_Tool.mp4",
        pic: null,
        description: "Draw rectangles",
        videoTimeout: 2000,
        enhanced: true,
        learnMore: null,
      }),
    );
    expect(html).not.toContain("g-tooltip-content-video");
  });

  it("ignores ?branding=... query parameter when brandingQueryParam is false", () => {
    setFeatures({ brandingQueryParam: false });
    expect(
      resolveBranding({ search: "?branding=classic", override: undefined, stored: null }),
    ).toEqual({
      branding: "next",
      store: null,
    });

    const match = /<script>([\s\S]*?)<\/script>/.exec(indexHtml);
    expect(match).not.toBeNull();
    const attrs: Record<string, string> = {};
    const stored = new Map<string, string>();
    const doc = {
      title: "Gravit Designer",
      documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) },
      head: { appendChild: () => undefined },
      createElement: () => ({ rel: "", href: "", id: "" }),
      querySelector: () => null,
    };
    const win = {
      location: { search: "?branding=classic" },
      __gdAllowBrandingQuery: false,
      localStorage: {
        getItem: (k: string) => stored.get(k) ?? null,
        setItem: (k: string, v: string) => stored.set(k, v),
      },
    };
    new Function("window", "document", "URLSearchParams", match?.[1] as string)(
      win,
      doc,
      URLSearchParams,
    );
    expect(attrs["data-branding"]).toBe("next");
    expect(stored.has("designer.branding")).toBe(false);
  });

  it("omits the top-level Help menu from _createMainMenu when helpMenu is false", () => {
    const dom = installFakeDom();
    try {
      setFeatures({ helpMenu: false });
      const addedMenus: string[] = [];
      const fakeMenu = () => ({ addItem() {}, update() {} });
      class FakeMenuItem {
        static Type = { Menu: "menu", Divider: "divider", Item: "item" };
        static ActivateEvent = "activate";
        static UpdateEvent = "update";
        private caption = "";
        setCaption(c: string) {
          this.caption = c;
        }
        setIcon() {}
        setPro() {}
        setNoHover() {}
        addClass() {}
        setEnabled() {}
        setChecked() {}
        setAction() {}
        setShortcutHint() {}
        addEventListener() {}
        getMenu() {
          return fakeMenu();
        }
        getCaption() {
          return this.caption;
        }
      }
      setLateModules({
        "menus/menu.ts": {
          Menu: class {
            addItem() {}
            update() {}
          },
        },
        "menus/menu-item.ts": { MenuItem: FakeMenuItem },
        "menus/menu-open-event.ts": {
          MenuOpenEvent: function FakeMenuOpenEvent() {
            /* test stub */
          },
        },
      });

      const instance = new Designer();
      const record = instance as unknown as {
        _mainMenu: ReturnType<typeof fakeMenu>;
        _actions: unknown[];
        _actionsMap: Record<string, unknown>;
        addMenu: (parent: unknown, caption: string) => ReturnType<typeof fakeMenu>;
        _createMainMenu: () => void;
      };
      record._mainMenu = fakeMenu();
      record._actions = [
        {
          getId: () => "file.new",
          isAvailable: () => true,
          getCategory: () => Category.CATEGORY_FILE,
          getGroup: () => "",
          getGroupIcon: () => null,
          getTitle: () => "New",
          getIcon: () => null,
          isCheckable: () => false,
          getShortcut: () => null,
          isShortcutGlobal: () => false,
          isPro: () => false,
          getStyleClass: () => "",
          noHover: () => false,
          getAdditionalShortcuts: () => null,
        },
        {
          getId: () => "help.shortcuts",
          isAvailable: () => true,
          getCategory: () => Category.CATEGORY_HELP_LEARN,
          getGroup: () => "learn",
          getGroupIcon: () => null,
          getTitle: () => "Shortcuts",
          getIcon: () => null,
          isCheckable: () => false,
          getShortcut: () => null,
          isShortcutGlobal: () => false,
          isPro: () => false,
          getStyleClass: () => "",
          noHover: () => false,
          getAdditionalShortcuts: () => null,
        },
      ];
      record.addMenu = (parent, caption) => {
        if (!parent) addedMenus.push(caption);
        return fakeMenu();
      };

      record._createMainMenu();
      expect(addedMenus).not.toContain(Category.CATEGORY_HELP.label);
      expect(addedMenus).toContain(Category.CATEGORY_FILE.label);
    } finally {
      dom.uninstall();
    }
  });

  it("hides help link actions and footer links when helpMenu is false", () => {
    setFeatures({ helpMenu: false });
    const tutorials = OpenLinkAction.Links.find((l) => l.name === "tutorials");
    const userGuide = OpenLinkAction.Links.find((l) => l.name === "user-guide");
    expect(tutorials).toBeDefined();
    expect(userGuide).toBeDefined();
    if (!tutorials || !userGuide) return;
    expect(new OpenLinkAction(tutorials).isAvailable()).toBe(false);
    expect(new OpenLinkAction(userGuide).isVisible()).toBe(false);

    const html = renderToStaticMarkup(
      createElement(WelcomeScreenView, {
        entries: [],
        links: [],
        presets: [],
        texts: {
          width: "W",
          height: "H",
          createCanvas: "Create",
          leaveEmpty: "Infinite",
          dontShow: "Don't show",
        },
        state: {
          activeOption: null,
          activeSeparators: new Set<number>(),
          footer: null,
          version: "",
        },
        widthRef: () => undefined,
        heightRef: () => undefined,
        onSizeKeyDown: () => undefined,
        onCreate: () => undefined,
        onPresetClick: () => undefined,
        onDontShowChange: () => undefined,
        onVersionClick: () => undefined,
      }),
    );
    expect(html).not.toContain('class="footer"');
    expect(html).not.toContain("links-container");
  });
});
