/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as automation from "../automation.js";
import type * as demo from "../demo.js";
import type * as http from "../http.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_availability from "../lib/availability.js";
import type * as lib_constants from "../lib/constants.js";
import type * as lib_dates from "../lib/dates.js";
import type * as lib_dayArg from "../lib/dayArg.js";
import type * as lib_hmac from "../lib/hmac.js";
import type * as lib_notify from "../lib/notify.js";
import type * as loans from "../loans.js";
import type * as notifications from "../notifications.js";
import type * as tools from "../tools.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  automation: typeof automation;
  demo: typeof demo;
  http: typeof http;
  "lib/auth": typeof lib_auth;
  "lib/availability": typeof lib_availability;
  "lib/constants": typeof lib_constants;
  "lib/dates": typeof lib_dates;
  "lib/dayArg": typeof lib_dayArg;
  "lib/hmac": typeof lib_hmac;
  "lib/notify": typeof lib_notify;
  loans: typeof loans;
  notifications: typeof notifications;
  tools: typeof tools;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
