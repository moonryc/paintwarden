// Imported before the server's other dependencies so initialization failures are
// recorded too. This module must not depend on the database, auth or server.
import { installFatalCrashLogging } from "./crash-log";

installFatalCrashLogging();
