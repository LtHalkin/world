// terrawar.pages.dev — forwards every request (pages, API, WebSockets) to the
// terra-conquest Worker, which serves the game and hosts multiplayer rooms.
export default {
  fetch(request, env) {
    return env.GAME.fetch(request);
  },
};
