import "./instrument";
import server from "./app";
import { fatalExit, markStarted } from "./lib/lifecycle";
import { logger } from "./lib/logger";

const PORT = process.env.PORT || 3000;

// Express 5 hands a listen error (e.g. port in use) to this callback instead of throwing it.
server.listen(PORT, (err?: Error) => {
    if (err) return fatalExit("server.listen_failed", err, `Cannot listen on port ${PORT}, shutting down`);
    markStarted();
    logger.info({ event: "server.started", port: Number(PORT) }, `Server listening on port ${PORT}`);
});
