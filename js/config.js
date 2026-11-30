(() => {
  // Set this public URL with the release tool after the shared backend is ready.
  const productionApi = "https://script.google.com/macros/s/AKfycbw-cm-VItXS2tcnDR9MlUhV57Ux-SHaHsiwXujWqHOTHF5Ay4OKhpw_teXQuwRH7Hg/exec";
  const { hostname, pathname, protocol, href } = window.location;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  const live = protocol === "https:" && hostname === "sprucewilliams.github.io" && pathname.startsWith("/Slaps-Online/");
  window.API = { BASE: local ? new URL("api", href).href : live ? productionApi : "" };
})();
