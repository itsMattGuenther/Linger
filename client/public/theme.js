// The theme chosen on this computer or phone, put on the page before it
// draws (#964, src/next/core/theme.ts). Every window loads next.html, which
// runs this first, as a plain script that holds up the page until it's
// done. The app's own code is a module, which runs only after the page could
// already have drawn The door's colors for a moment. The page's content
// security policy runs only Linger's own files (script-src 'self'), so this
// is a file rather than a script written into the page.
//
// The six themes below are in tokens.css, and only their id is saved. Any
// other is saved with its colors (#1102): which of the six it stands on, and
// the tokens over it, which core/theme.ts worked out. The key and the six are
// core/theme.ts's; theme.test.ts checks they match. Anything else, or
// storage that won't answer, is The door.
(function () {
  var TUNED = ["door", "after-dark", "porch-light", "dusk", "original", "daylight"];
  var root = document.documentElement;
  var theme = "door";
  try {
    var saved = window.localStorage.getItem("linger.next.theme");
    if (TUNED.indexOf(saved) >= 0) theme = saved;
    else if (saved && saved.charAt(0) === "{") {
      var look = JSON.parse(saved);
      if (TUNED.indexOf(look.base) >= 0 && look.tokens) {
        for (var name in look.tokens) if (name.indexOf("--") === 0) root.style.setProperty(name, look.tokens[name]);
        theme = look.base;
      }
    }
  } catch (refused) {
    // Storage switched off, or not a theme: The door.
  }
  root.setAttribute("data-theme", theme);
})();
