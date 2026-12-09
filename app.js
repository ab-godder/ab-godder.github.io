(function () {
  "use strict";

  var DIET = ["Vegan Option", "Vegetarian Option", "Halal", "Kosher"];
  var BADGE_ABBR = {
    "Milk": "Milk", "Egg": "Egg", "Shellfish": "Shell", "Fish": "Fish", "Tree Nuts": "TreeNut",
    "Wheat": "Wheat", "Peanuts": "PNut", "Sesame": "Sesame", "Soybeans": "Soy",
    "Gluten": "Gluten", "Pork": "Pork", "Alcohol": "Alc",
    "Vegan Option": "Vegan", "Vegetarian Option": "Veg", "Halal": "Halal", "Kosher": "Kosher"
  };
  var CO2_CLASS = { "Low Carbon Footprint": "low", "Medium Carbon Footprint": "med", "High Carbon Footprint": "high" };

  // Dishes worth calling out. Edit this list to taste.
  var HIGHLIGHT = /\b(brisket|tri[- ]?tip|pizza|burgers?|cheeseburgers?|pulled pork|carnitas|carne asada|al pastor|birria|ribs|short rib|wings|fried chicken|chicken tenders|chicken and waffles|cheesesteak|orange chicken|bulgogi|katsu|lasagna|mac (?:&|and) cheese|steak)\b/i;
  var NOT_HIGHLIGHT = /\b(tofu|lentil|sauce|soup|fries|chips|gardein)\b/i;
  // Bars that are the same every day, regardless of how often the feed lists them.
  var STAPLE_CATEGORY = /salad bar|deli bar|soft serve|fresh fruit|condiment|spreads|cereal|yogurt|bread/i;
  // An item on at least this share of a location's meals in the data window is a staple.
  var STAPLE_SHARE = 0.5;

  var state = {
    data: null,
    date: null,
    search: "",
    searchAllDays: false,
    staples: {}, // locationSlug -> Set of item names
    activeMeal: {} // "date|locationSlug" -> meal index the user picked
  };

  var els = {
    dateTabs: document.getElementById("date-tabs"),
    locations: document.getElementById("locations"),
    emptyState: document.getElementById("empty-state"),
    search: document.getElementById("search"),
    searchAllDays: document.getElementById("search-all-days"),
    updatedAt: document.getElementById("updated-at"),
    themeToggle: document.getElementById("theme-toggle"),
    themeIcon: document.getElementById("theme-icon"),
    scrollTop: document.getElementById("scroll-top")
  };

  function loadPrefs() {
    try {
      var raw = localStorage.getItem("bdm-prefs");
      if (!raw) return;
      var p = JSON.parse(raw);
      if (typeof p.searchAllDays === "boolean") state.searchAllDays = p.searchAllDays;
    } catch (e) { /* ignore */ }
  }

  function savePrefs() {
    try {
      localStorage.setItem("bdm-prefs", JSON.stringify({ searchAllDays: state.searchAllDays }));
    } catch (e) { /* ignore */ }
  }

  els.searchAllDays.addEventListener("change", function () {
    state.searchAllDays = els.searchAllDays.checked;
    savePrefs();
    renderLocations();
  });

  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem("bdm-theme"); } catch (e) {}
    if (saved) {
      document.documentElement.setAttribute("data-theme", saved);
    }
    updateThemeIcon();
  }

  function updateThemeIcon() {
    var explicit = document.documentElement.getAttribute("data-theme");
    var dark = explicit ? explicit === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    els.themeIcon.textContent = dark ? "☀️" : "🌙";
  }

  els.themeToggle.addEventListener("click", function () {
    var current = document.documentElement.getAttribute("data-theme");
    var systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    var currentlyDark = current ? current === "dark" : systemDark;
    var next = currentlyDark ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("bdm-theme", next); } catch (e) {}
    updateThemeIcon();
  });

  window.addEventListener("scroll", function () {
    els.scrollTop.hidden = window.scrollY < 400;
  });
  els.scrollTop.addEventListener("click", function () {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  function fmtUpdated(iso) {
    try {
      var d = new Date(iso);
      return "Updated " + d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    } catch (e) {
      return "";
    }
  }

  // All date math is done in Berkeley time, regardless of the viewer's zone.
  var TZ = "America/Los_Angeles";

  function pacificNow() {
    var parts = {};
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
    return {
      date: parts.year + parts.month + parts.day,
      minutes: parseInt(parts.hour, 10) * 60 + parseInt(parts.minute, 10)
    };
  }

  function dayDiff(a, b) {
    function toUTC(s) { return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)); }
    return Math.round((toUTC(a) - toUTC(b)) / 86400000);
  }

  // The labels baked into menus.json are relative to when it was generated,
  // so recompute them against the current date.
  function relabelDates(data) {
    var today = pacificNow().date;
    data.dates.forEach(function (d) {
      var delta = dayDiff(d.date, today);
      d.label = delta === -1 ? "Yesterday" : delta === 0 ? "Today" : delta === 1 ? "Tomorrow" : d.display;
    });
    var current = data.dates.filter(function (d) { return dayDiff(d.date, today) >= -1; });
    if (current.length) data.dates = current;
    return today;
  }

  function parseClock(s) {
    var m = /(\d{1,2}):(\d{2})\s*([ap])\.?m\.?/i.exec(s);
    if (!m) return null;
    var h = parseInt(m[1], 10) % 12;
    if (m[3].toLowerCase() === "p") h += 12;
    return h * 60 + parseInt(m[2], 10);
  }

  function parseRange(h) {
    var parts = h.split(/\s+-\s+/);
    var start = parseClock(parts[0] || ""), end = parseClock(parts[1] || "");
    return start === null || end === null ? null : { start: start, end: end };
  }

  function inRange(r, minutes) {
    return r.end > r.start ? minutes >= r.start && minutes < r.end
                           : minutes >= r.start || minutes < r.end;
  }

  // Open/closed from the posted hours, since the scraped status is a snapshot.
  function liveStatus(loc, dateStr) {
    if (!loc.hours.length) return "Closed";
    var now = pacificNow();
    if (dateStr !== now.date) return "";
    var open = loc.hours.some(function (h) {
      var r = parseRange(h);
      return r && inRange(r, now.minutes);
    });
    return open ? "Now Open" : "Now Closed";
  }

  // Fallback windows for when a location's hours don't line up one-to-one with its meals.
  var MEAL_WINDOWS = [
    [/breakfast/i, { start: 7 * 60, end: 10 * 60 + 30 }],
    [/brunch/i, { start: 10 * 60, end: 15 * 60 }],
    [/lunch/i, { start: 11 * 60, end: 16 * 60 }],
    [/dinner/i, { start: 16 * 60, end: 21 * 60 }]
  ];

  function mealWindow(loc, idx) {
    if (loc.hours.length === loc.meals.length) {
      var r = parseRange(loc.hours[idx]);
      if (r) return r;
    }
    var hit = MEAL_WINDOWS.find(function (w) { return w[0].test(loc.meals[idx].name); });
    return hit ? hit[1] : null;
  }

  // The meal being served now, else the next one up, else the last of the day.
  function currentMealIndex(loc) {
    var minutes = pacificNow().minutes;
    var windows = loc.meals.map(function (m, i) { return mealWindow(loc, i); });
    var serving = windows.findIndex(function (w) { return w && inRange(w, minutes); });
    if (serving !== -1) return serving;
    var next = windows.findIndex(function (w) { return w && w.start > minutes; });
    return next !== -1 ? next : loc.meals.length - 1;
  }

  function computeStaples(data) {
    var slots = {}, seen = {};
    Object.keys(data.by_date).forEach(function (dateStr) {
      data.by_date[dateStr].locations.forEach(function (loc) {
        loc.meals.forEach(function (meal) {
          slots[loc.slug] = (slots[loc.slug] || 0) + 1;
          var counts = seen[loc.slug] = seen[loc.slug] || {};
          var names = new Set();
          meal.categories.forEach(function (cat) {
            cat.items.forEach(function (item) { names.add(item.name); });
          });
          names.forEach(function (n) { counts[n] = (counts[n] || 0) + 1; });
        });
      });
    });
    var staples = {};
    Object.keys(seen).forEach(function (slug) {
      staples[slug] = new Set(Object.keys(seen[slug]).filter(function (n) {
        return seen[slug][n] / slots[slug] >= STAPLE_SHARE;
      }));
    });
    return staples;
  }

  function isHighlight(item) {
    return HIGHLIGHT.test(item.name) && !NOT_HIGHLIGHT.test(item.name);
  }

  function renderDateTabs() {
    els.dateTabs.innerHTML = "";
    state.data.dates.forEach(function (d) {
      var btn = document.createElement("button");
      btn.className = "date-tab" + (d.date === state.date ? " active" : "");
      btn.type = "button";
      btn.textContent = d.label === "Today" || d.label === "Yesterday" || d.label === "Tomorrow" ? d.label : d.display;
      btn.addEventListener("click", function () {
        state.date = d.date;
        render();
      });
      els.dateTabs.appendChild(btn);
    });
  }

  function itemVisible(item) {
    var q = state.search.trim().toLowerCase();
    if (q) {
      var hay = (item.name + " " + item.icons.join(" ")).toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  }

  function badgeFor(label) {
    if (CO2_CLASS[label]) {
      var dot = document.createElement("span");
      dot.className = "badge badge-co2 " + CO2_CLASS[label];
      dot.title = label;
      return dot;
    }
    var b = document.createElement("span");
    var isDiet = DIET.indexOf(label) !== -1;
    b.className = "badge " + (isDiet ? "badge-diet" : "badge-allergen");
    b.title = label;
    b.textContent = BADGE_ABBR[label] || label;
    return b;
  }

  function buildItemRow(item, highlight) {
    var row = document.createElement("div");
    row.className = "item-row" + (highlight ? " highlight" : "");
    var name = document.createElement("span");
    name.className = "item-name";
    name.textContent = item.name;
    row.appendChild(name);

    var badges = document.createElement("span");
    badges.className = "badges";
    item.icons.forEach(function (icon) { badges.appendChild(badgeFor(icon)); });
    row.appendChild(badges);
    return row;
  }

  function buildCategory(title, items, className, highlight) {
    var catEl = document.createElement("div");
    catEl.className = "category" + (className ? " " + className : "");
    var h = document.createElement("p");
    h.className = "category-name";
    h.textContent = title;
    catEl.appendChild(h);
    items.forEach(function (item) { catEl.appendChild(buildItemRow(item, highlight)); });
    return catEl;
  }

  // Splits a meal into highlights, the rotating menu by category, and the
  // everyday staples, which stay collapsed unless a search hits them.
  function buildMealBody(meal, staples) {
    var wrap = document.createElement("div");
    wrap.className = "meal-body";
    var highlights = [], categories = [], everyday = [], placed = new Set();

    meal.categories.forEach(function (cat) {
      var rest = [];
      cat.items.filter(itemVisible).forEach(function (item) {
        if (placed.has(item.name)) return;
        placed.add(item.name);
        if (isHighlight(item)) highlights.push(item);
        else if (staples.has(item.name) || STAPLE_CATEGORY.test(cat.name)) everyday.push(item);
        else rest.push(item);
      });
      if (rest.length) categories.push({ name: cat.name, items: rest });
    });

    if (highlights.length) wrap.appendChild(buildCategory("★ Highlights", highlights, "highlights", true));
    categories.forEach(function (cat) { wrap.appendChild(buildCategory(cat.name, cat.items)); });

    if (everyday.length) {
      var details = document.createElement("details");
      details.className = "everyday";
      details.open = !!state.search.trim();
      var summary = document.createElement("summary");
      summary.textContent = "Everyday items (" + everyday.length + ")";
      details.appendChild(summary);
      details.appendChild(buildCategory("", everyday));
      wrap.appendChild(details);
    }

    return { el: wrap, anyVisible: placed.size > 0 };
  }

  function buildLocationCard(loc, dateStr) {
    var card = document.createElement("article");
    card.className = "loc-card";

    var header = document.createElement("div");
    header.className = "loc-header";
    var left = document.createElement("div");
    var name = document.createElement("h2");
    name.className = "loc-name";
    name.textContent = loc.name;
    left.appendChild(name);
    if (loc.hours.length) {
      var hours = document.createElement("div");
      hours.className = "loc-hours";
      loc.hours.forEach(function (h) {
        var s = document.createElement("span");
        s.textContent = h;
        hours.appendChild(s);
      });
      left.appendChild(hours);
    }
    header.appendChild(left);

    var status = liveStatus(loc, dateStr);
    if (status) {
      var pill = document.createElement("span");
      pill.className = "status-pill " + (/open/i.test(status) ? "open" : "closed");
      pill.textContent = status;
      header.appendChild(pill);
    }
    card.appendChild(header);

    if (!loc.meals.length) {
      var none = document.createElement("p");
      none.className = "no-meals";
      none.textContent = "No menu posted for this date.";
      card.appendChild(none);
      return { el: card, anyVisible: true };
    }

    var pickKey = dateStr + "|" + loc.slug;
    var activeIdx = state.activeMeal[pickKey];
    if (activeIdx === undefined || activeIdx >= loc.meals.length) activeIdx = currentMealIndex(loc);

    var staples = state.staples[loc.slug] || new Set();
    var bodies = loc.meals.map(function (meal) { return buildMealBody(meal, staples); });
    var hasFilters = !!state.search.trim();

    // If a search is active but the selected tab has no matches, jump to the
    // first tab that does, without overwriting the user's pick.
    var displayIdx = activeIdx;
    if (hasFilters && !bodies[displayIdx].anyVisible) {
      var matchIdx = bodies.findIndex(function (b) { return b.anyVisible; });
      if (matchIdx !== -1) displayIdx = matchIdx;
    }

    var tabs = document.createElement("div");
    tabs.className = "meal-tabs";
    var bodyHolder = document.createElement("div");

    if (loc.meals.length > 1) {
      loc.meals.forEach(function (meal, idx) {
        var t = document.createElement("button");
        t.type = "button";
        t.className = "meal-tab" + (idx === displayIdx ? " active" : "");
        t.textContent = meal.name.replace(/^\w+ - /, "");
        t.addEventListener("click", function () {
          state.activeMeal[pickKey] = idx;
          render();
        });
        tabs.appendChild(t);
      });
      card.appendChild(tabs);
    }

    bodyHolder.appendChild(bodies[displayIdx].el);
    card.appendChild(bodyHolder);

    var visible = !hasFilters || bodies[displayIdx].anyVisible;
    return { el: card, anyVisible: visible };
  }

  function scopeDates() {
    if (!state.search.trim() || !state.searchAllDays) return [state.date];
    return state.data.dates.map(function (d) { return d.date; });
  }

  function dateHeaderText(dateStr) {
    var meta = state.data.dates.find(function (d) { return d.date === dateStr; });
    if (!meta) return dateStr;
    var relative = { Yesterday: 1, Today: 1, Tomorrow: 1 };
    return relative[meta.label] ? meta.label + " — " + meta.display : meta.label;
  }

  function renderLocations() {
    els.locations.innerHTML = "";
    var dates = scopeDates();
    var multiDay = dates.length > 1;
    var visibleCount = 0;

    dates.forEach(function (dateStr) {
      var dateBlock = state.data.by_date[dateStr];
      if (!dateBlock) return;

      var cards = dateBlock.locations
        .map(function (loc) { return buildLocationCard(loc, dateStr); })
        .filter(function (built) { return built.anyVisible; });

      if (cards.length === 0) return;
      visibleCount += cards.length;

      if (multiDay) {
        var header = document.createElement("h3");
        header.className = "date-section-header";
        header.textContent = dateHeaderText(dateStr);
        els.locations.appendChild(header);
      }
      cards.forEach(function (built) { els.locations.appendChild(built.el); });
    });

    els.emptyState.hidden = visibleCount > 0;
  }

  var searchDebounce;
  els.search.addEventListener("input", function () {
    clearTimeout(searchDebounce);
    var val = els.search.value;
    searchDebounce = setTimeout(function () {
      state.search = val;
      renderLocations();
    }, 120);
  });

  function render() {
    renderDateTabs();
    renderLocations();
  }

  var loadedDay = null;
  var loadedAt = 0;

  function load() {
    return fetch("data/menus.json", { cache: "no-store" })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (data) {
        var prevToday = loadedDay;
        var today = relabelDates(data);
        state.data = data;
        state.staples = computeStaples(data);
        loadedDay = today;
        if (prevToday !== today) state.activeMeal = {};
        loadedAt = Date.now();
        // Keep the user's picked date across refreshes, unless the day rolled over.
        var keep = state.date && prevToday === today &&
          data.dates.some(function (d) { return d.date === state.date; });
        if (!keep) {
          var todayEntry = data.dates.find(function (d) { return d.date === today; });
          var upcoming = data.dates.find(function (d) { return d.date >= today; });
          var fallback = upcoming || data.dates[data.dates.length - 1];
          state.date = todayEntry ? todayEntry.date : (fallback && fallback.date);
        }
        els.updatedAt.textContent = fmtUpdated(data.generated_at);
        render();
      });
  }

  loadPrefs();
  els.searchAllDays.checked = state.searchAllDays;

  // Tabs left open (or restored from the background) pick up new data and
  // roll "Today" over at midnight without a manual reload.
  function refreshIfStale() {
    if (!state.data) return;
    if (pacificNow().date !== loadedDay || Date.now() - loadedAt > 30 * 60 * 1000) {
      load().catch(function () { /* keep showing what we have */ });
    } else {
      render();
    }
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") refreshIfStale();
  });
  setInterval(refreshIfStale, 5 * 60 * 1000);

  load()
    .catch(function (err) {
      els.updatedAt.textContent = "Could not load menu data";
      els.locations.innerHTML = "<p style='color:var(--text-muted)'>Failed to load data/menus.json (" + err.message + "). If you opened this file directly, serve it over HTTP instead (e.g. <code>python -m http.server</code>) since browsers block local file fetches.</p>";
    });

  initTheme();
})();
