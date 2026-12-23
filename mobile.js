(function () {
  "use strict";

  const MOBILE_QUERY = window.matchMedia("(max-width: 768px)");
  const STORE_PAGES_EXCLUDED = new Set(["admin.html", "reset-password.html", "book-staff.html"]);
  const ROOT_APP_PAGES = {
    "account.html": "/account",
    "cart.html": "/cart",
    "favorites.html": "/favorites",
    "index.html": "/",
    "my-books.html": "/my-books"
  };

  function pageName() {
    if (window.KutadguRoutes) return window.KutadguRoutes.pageFile(location.pathname) || "index.html";
    return (location.pathname.split("/").pop() || "index.html").split(/[?#]/)[0];
  }

  function storefrontAppHref(page) {
    const raw = String(page || "").trim();
    if (!raw) return raw;
    if (raw.startsWith("/") || raw.startsWith("#")) {
      if (raw.startsWith("#") && pageName() !== "" && pageName() !== "index.html") return `/${raw}`;
      return raw;
    }
    return ROOT_APP_PAGES[raw] || raw;
  }

  function normalizeRootAppLinks(root) {
    if (!root) return;
    root.querySelectorAll("a[href]").forEach((a) => {
      const href = String(a.getAttribute("href") || "").trim();
      const file = href.split(/[?#]/)[0].replace(/^\.\//, "").split("/").pop();
      if (ROOT_APP_PAGES[file]) {
        const hash = href.includes("#") ? href.slice(href.indexOf("#")) : "";
        const dest = ROOT_APP_PAGES[file];
        a.setAttribute("href", dest === "/" ? (hash ? `/${hash}` : "/") : dest + hash);
        return;
      }
      if (href.startsWith("#") && pageName() !== "" && pageName() !== "index.html") {
        a.setAttribute("href", `/${href}`);
      }
    });
    root.querySelectorAll("img[src], source[srcset]").forEach((node) => {
      ["src", "srcset"].forEach((attr) => {
        const value = String(node.getAttribute(attr) || "").trim();
        if (!value || value.startsWith("/") || value.startsWith("data:") || /^(https?:)?\/\//i.test(value)) return;
        node.setAttribute(attr, `/${value.replace(/^\.\//, "")}`);
      });
    });
  }

  function categoriesMenuHref() {
    return storefrontAppHref("/#bookCategories");
  }

  function syncCategoriesMenuLink(menu) {
    if (!menu) return;
    const href = categoriesMenuHref();
    const labeled = [...menu.querySelectorAll("a")].find((a) => String(a.textContent || "").replace(/\s+/g, " ").trim() === "كىتاب تۈرلىرى");
    if (labeled) {
      labeled.setAttribute("href", href);
      return;
    }
    let injected = menu.querySelector("a[data-mobile-categories]");
    if (!MOBILE_QUERY.matches) {
      if (injected) injected.remove();
      return;
    }
    if (injected) {
      injected.setAttribute("href", href);
      return;
    }
    injected = link("كىتاب تۈرلىرى", "/#bookCategories", "");
    injected.setAttribute("data-mobile-categories", "1");
    const books = menu.querySelector("a[href='/books'], a.kutadgu-header-books");
    if (books && books.parentNode) books.after(injected);
    else menu.appendChild(injected);
  }

  function link(label, href, icon) {
    const a = document.createElement("a");
    a.href = storefrontAppHref(href);
    a.innerHTML = `<span aria-hidden="true">${icon}</span><span>${label}</span>`;
    return a;
  }

  function buildMenu() {
    const menu = document.createElement("nav");
    menu.className = "mobile-site-menu";
    menu.id = "mobileSiteMenu";
    menu.setAttribute("aria-label", "ئاساسلىق يول باشلاش");
    [
      ["باش بەت", "/", ""],
      ["كىتابلار", "/books", ""],
      ["كىتاب تۈرلىرى", "/#bookCategories", ""],
      ["ياقتۇرغانلار", "favorites.html", ""],
      ["سېۋەت", "cart.html", ""],
      ["ھېسابىم / ئەزا بولۇش", "account.html", ""],
      ["بىز ھەققىدە", "/#about", "ℹ"],
      ["ئالاقە", "/#contact", ""]
    ].forEach(([label, href, icon]) => menu.appendChild(link(label, href, icon)));
    return menu;
  }

  function ensureMenuControls(header, menu) {
    const themeButton = document.querySelector(".theme-button, .theme-toggle");
    if (themeButton && !menu.contains(themeButton)) menu.appendChild(themeButton);
    let toggle = header.querySelector(".mobile-menu-toggle");
    if (!toggle) {
      toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "mobile-menu-toggle";
      toggle.setAttribute("aria-label", "تىزىملىكنى ئېچىش");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-controls", menu.id || "mobileSiteMenu");
      toggle.textContent = "";
      header.appendChild(toggle);
    }

    let cart = header.querySelector(".mobile-header-cart");
    if (!cart) {
      cart = document.createElement("a");
      cart.className = "mobile-header-cart";
      cart.href = storefrontAppHref("cart.html");
      cart.setAttribute("aria-label", "سېۋەت");
      cart.innerHTML = `<span class="cart-count" data-kutadgu-count-state="pending"></span>`;
      header.appendChild(cart);
    }

    let backdrop = document.querySelector(".mobile-menu-backdrop");
    if (!backdrop) {
      backdrop = document.createElement("div");
      backdrop.className = "mobile-menu-backdrop";
      backdrop.hidden = false;
      document.body.appendChild(backdrop);
    }

    const homeParent = menu.parentElement;
    const homeNext = menu.nextSibling;
    const hoistMenu = () => {
      menu.classList.add("mobile-site-menu");
      if (!menu.id) menu.id = "mobileSiteMenu";
      if (menu.parentElement === document.body) {
        syncCategoriesMenuLink(menu);
        return;
      }
      if (backdrop.parentElement === document.body) document.body.insertBefore(menu, backdrop);
      else document.body.appendChild(menu);
      syncCategoriesMenuLink(menu);
    };
    const restoreMenu = () => {
      menu.querySelectorAll("a[data-mobile-categories]").forEach((a) => a.remove());
      if (!homeParent || menu.parentElement === homeParent) return;
      if (homeNext && homeNext.parentNode === homeParent) homeParent.insertBefore(menu, homeNext);
      else homeParent.appendChild(menu);
    };

    const close = () => {
      menu.classList.remove("is-open");
      backdrop.classList.remove("is-open");
      document.body.classList.remove("mobile-menu-open");
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-label", "تىزىملىكنى ئېچىش");
      toggle.textContent = "";
    };
    const open = () => {
      hoistMenu();
      menu.classList.add("is-open");
      backdrop.classList.add("is-open");
      document.body.classList.add("mobile-menu-open");
      toggle.setAttribute("aria-expanded", "true");
      toggle.setAttribute("aria-label", "تىزىملىكنى يېپىش");
      toggle.textContent = "×";
    };

    if (MOBILE_QUERY.matches) hoistMenu();

    toggle.addEventListener("click", () => menu.classList.contains("is-open") ? close() : open());
    backdrop.addEventListener("click", close);
    menu.querySelectorAll("a").forEach(a => a.addEventListener("click", close));
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && menu.classList.contains("is-open")) close();
    });
    MOBILE_QUERY.addEventListener?.("change", event => {
      if (event.matches) hoistMenu();
      else {
        close();
        restoreMenu();
      }
    });
  }

  function enhanceHeader() {
    if (window.KutadguPublicHeader && typeof window.KutadguPublicHeader.ensure === "function") {
      window.KutadguPublicHeader.ensure();
    }
    if (STORE_PAGES_EXCLUDED.has(pageName())) return;
    const accountHeader = document.querySelector("body[data-account-page] .account-topbar:not(.kutadgu-public-header)");
    if (accountHeader) {
      const themeButton = document.querySelector(".theme-button, .theme-toggle");
      if (themeButton) {
        themeButton.classList.add("account-mobile-theme");
        accountHeader.appendChild(themeButton);
      }
      return;
    }
    const existing = document.querySelector("body > header.kutadgu-public-header") ||
      document.querySelector("body > header:not(.account-topbar):not(.admin-topbar)");
    if (existing) {
      existing.classList.add("is-mobile-enhanced");
      document.body.classList.add("has-mobile-fixed-header");
      const menu = existing.querySelector("nav") || buildMenu();
      if (!menu.parentElement) {
        const main = existing.querySelector(".kutadgu-public-header-main") || existing;
        main.appendChild(menu);
      }
      if (!menu.id) menu.id = "mobileSiteMenu";
      normalizeRootAppLinks(existing);
      normalizeRootAppLinks(menu);
      ensureMenuControls(existing, menu);
      if (MOBILE_QUERY.matches) syncCategoriesMenuLink(menu);
      return;
    }

    if (document.querySelector(".mobile-site-header")) return;
    const header = document.createElement("header");
    header.className = "mobile-site-header";
    document.body.classList.add("has-mobile-fixed-header");
    const brand = document.createElement("a");
    brand.className = "mobile-site-brand";
    brand.href = "/";
    brand.innerHTML = `<picture class="kutadgu-site-logo-picture"><source type="image/webp" srcset="/kutadgu-logo-128.webp"><img src="/kutadgu-logo-128.png" alt="قۇتادغۇبىلىك لوگوسى" width="32" height="32" decoding="async"></picture><span>قۇتادغۇبىلىك كىتابخانىسى</span>`;
    const menu = buildMenu();
    header.append(brand, menu);
    document.body.prepend(header);
    ensureMenuControls(header, menu);
    syncCategoriesMenuLink(menu);
  }

  function ensureBottomNav() {
    if (STORE_PAGES_EXCLUDED.has(pageName()) || document.querySelector(".mobile-bottom-nav")) return;
    const nav = document.createElement("nav");
    nav.className = "mobile-bottom-nav";
    nav.setAttribute("aria-label", "تېلېفون تېز يول باشلاش");
    nav.innerHTML = `
      <a href="/cart" data-mobile-page="cart.html"><span class="mobile-bottom-icon" aria-hidden="true"></span><span>سېۋەت</span><span class="cart-count" data-kutadgu-count-state="pending"></span></a>
      <a href="/favorites" data-mobile-page="favorites.html"><span class="mobile-bottom-icon" aria-hidden="true"></span><span>ياقتۇرغانلىرىم</span></a>
      <a href="/account" data-mobile-page="account.html"><span class="mobile-bottom-icon" aria-hidden="true"></span><span>كىرىش / ئەزا</span></a>`;
    const current = pageName();
    [...nav.querySelectorAll("[data-mobile-page]")]
      .find(item => item.dataset.mobilePage === current)
      ?.setAttribute("aria-current", "page");
    document.body.appendChild(nav);
    document.body.classList.add("has-mobile-bottom-nav");
    if (window.kutadguShop && typeof window.kutadguShop.updateBadge === "function") {
      window.kutadguShop.updateBadge();
    } else if (window.KutadguMember && typeof window.KutadguMember.refreshSafeCartCount === "function") {
      window.KutadguMember.refreshSafeCartCount();
    }
  }

  function countActiveFilters(panel) {
    return [...panel.querySelectorAll("input, select")].reduce((count, control) => {
      if (control.matches("[type=checkbox], [type=radio]")) return count + (control.checked ? 1 : 0);
      const value = String(control.value || "").trim();
      const isDefaultSort = control.id === "searchSort" || control.id === "catalogSort";
      return count + (value && !(isDefaultSort && value === "relevance") ? 1 : 0);
    }, 0);
  }

  function hideHomepagePremiumFilterToggle(scope) {
    const root = scope && scope.querySelectorAll ? scope : document;
    const cards = root.matches?.(".home-search-card") ? [root] : [...(root.querySelectorAll?.(".home-search-card") || [])];
    cards.forEach(card => {
      if (!card.querySelector(".mobile-filter-toggle")) return;
      card.querySelectorAll(".premium-filter-toggle").forEach(button => {
        button.hidden = true;
        button.setAttribute("hidden", "");
        button.setAttribute("aria-hidden", "true");
      });
    });
  }

  function setFilterPanelOpen(panel, toggle, open) {
    panel.classList.toggle("is-open", open);
    panel.classList.toggle("is-collapsed", !open);
    panel.removeAttribute("aria-hidden");
    panel.querySelectorAll(".advanced-search-filters, .catalog-filter-extra").forEach((extra) => {
      extra.setAttribute("aria-hidden", open ? "false" : "true");
    });
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    const premium = panel.parentElement?.querySelector(".premium-filter-toggle");
    if (premium) premium.setAttribute("aria-expanded", open ? "true" : "false");
    panel.querySelectorAll(".category-filter-toggle").forEach((button) => {
      button.setAttribute("aria-expanded", open ? "true" : "false");
    });
  }

  function enhanceFilter(panel) {
    if (!panel || panel.dataset.mobileCollapsible === "1") return;
    panel.dataset.mobileCollapsible = "1";
    panel.classList.add("mobile-collapsible");
    panel.removeAttribute("aria-hidden");

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "mobile-filter-toggle";
    toggle.setAttribute("aria-expanded", "false");
    toggle.innerHTML = `<span>سۈزگۈچ ۋە تەرتىپلەش <span class="mobile-filter-badge" hidden>0</span></span><span class="mobile-filter-chevron" aria-hidden="true">⌄</span>`;
    panel.insertAdjacentElement("beforebegin", toggle);
    setFilterPanelOpen(panel, toggle, false);
    hideHomepagePremiumFilterToggle(panel.closest(".home-search-card") || document);

    const update = () => {
      const count = countActiveFilters(panel);
      const badge = toggle.querySelector(".mobile-filter-badge");
      badge.textContent = count;
      badge.hidden = count === 0;
      toggle.classList.toggle("has-active-filter", count > 0);
    };

    toggle.addEventListener("click", () => {
      const currentlyOpen = panel.classList.contains("is-open") && !panel.classList.contains("is-collapsed");
      setFilterPanelOpen(panel, toggle, !currentlyOpen);
    });
    panel.addEventListener("input", update);
    panel.addEventListener("change", update);
    panel.querySelector(".advanced-search-reset, .catalog-filter-reset")?.addEventListener("click", () => setTimeout(update));
    update();
  }

  function enhanceFilters() {
    document.querySelectorAll(".advanced-search-panel, .catalog-filter-bar").forEach(enhanceFilter);
    hideHomepagePremiumFilterToggle(document);
    const observer = new MutationObserver(records => {
      records.forEach(record => record.addedNodes.forEach(node => {
        if (!(node instanceof Element)) return;
        if (node.matches(".advanced-search-panel, .catalog-filter-bar")) enhanceFilter(node);
        node.querySelectorAll?.(".advanced-search-panel, .catalog-filter-bar").forEach(enhanceFilter);
        if (node.matches(".premium-filter-toggle, .home-search-card")) hideHomepagePremiumFilterToggle(document);
        node.querySelectorAll?.(".premium-filter-toggle").forEach(() => hideHomepagePremiumFilterToggle(document));
      }));
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function applyAutomaticDirection() {
    document.querySelectorAll("input, textarea").forEach(field => {
      const type = (field.getAttribute("type") || "text").toLowerCase();
      if (["email", "tel", "number", "password", "url"].includes(type)) return;
      if (!field.hasAttribute("dir") || field.getAttribute("dir") === "rtl") field.setAttribute("dir", "auto");
    });
  }

  function limitCarouselDots() {
    if (!MOBILE_QUERY.matches) {
      document.querySelectorAll(".home-carousel-dot").forEach(dot => {
        if (dot.classList.contains("mobile-dot-hidden")) dot.classList.remove("mobile-dot-hidden");
      });
      return;
    }
    const dots = [...document.querySelectorAll(".home-carousel-dot")];
    if (dots.length <= 7) {
      // Important: do not mutate the class attribute when there is nothing to remove.
      // The dots container is watched by a MutationObserver; unconditional classList.remove()
      // can trigger a self-sustaining observer loop on mobile browsers and freeze the UI.
      dots.forEach(dot => {
        if (dot.classList.contains("mobile-dot-hidden")) {
          dot.classList.remove("mobile-dot-hidden");
        }
      });
      return;
    }
    const active = Math.max(0, dots.findIndex(dot => dot.classList.contains("is-active")));
    let start = Math.max(0, active - 3);
    start = Math.min(start, dots.length - 7);
    dots.forEach((dot, index) => {
      const shouldHide = index < start || index >= start + 7;
      if (dot.classList.contains("mobile-dot-hidden") !== shouldHide) {
        dot.classList.toggle("mobile-dot-hidden", shouldHide);
      }
    });
  }

  function enhanceCarousel() {
    const viewport = document.querySelector("#homeCarouselViewport");
    if (!viewport || viewport.dataset.mobileSwipe === "1") return;
    viewport.dataset.mobileSwipe = "1";
    let startX = 0;
    let startY = 0;
    viewport.addEventListener("touchstart", event => {
      const touch = event.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
    }, { passive: true });
    viewport.addEventListener("touchend", event => {
      const touch = event.changedTouches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (Math.abs(dx) < 42 || Math.abs(dx) <= Math.abs(dy)) return;
      const button = dx < 0 ? document.querySelector("#carouselNext") : document.querySelector("#carouselPrev");
      button?.click();
      setTimeout(limitCarouselDots);
    }, { passive: true });

    const dots = document.querySelector("#homeCarouselDots");
    if (dots) {
      new MutationObserver(limitCarouselDots).observe(dots, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    }
    limitCarouselDots();
    window.addEventListener("resize", limitCarouselDots, { passive: true });
  }

  let initialized = false;

  function init() {
    if (initialized || !MOBILE_QUERY.matches) return;
    initialized = true;
    enhanceHeader();
    ensureBottomNav();
    enhanceFilters();
    applyAutomaticDirection();
    enhanceCarousel();
    new MutationObserver(applyAutomaticDirection).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
  MOBILE_QUERY.addEventListener?.("change", event => {
    if (event.matches) init();
  });
})();
