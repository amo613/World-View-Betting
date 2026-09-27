// The sliding window script as text for the web (spec 0020). The source of truth is
// `sliding-window.lua` beside this file, which the engine compiles in with
// `include_str!`; a test keeps this copy byte identical to it.
export const SLIDING_WINDOW_LUA = `-- Sliding window rate limit over two fixed windows (spec 0020, rate limiting child).
-- The same bytes run from the web (TypeScript) and the engine (Rust include_str!).
-- KEYS[1]: the key prefix, e.g. rl:public_read:ip:203.0.113.9
-- ARGV[1]: the limit per window
-- ARGV[2]: the window length in seconds
-- ARGV[3]: now in milliseconds, or empty to read the Redis clock
-- Returns { allowed (1 or 0), remaining, retry after in seconds }.
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2]) * 1000
local now = tonumber(ARGV[3])
if not now then
  local t = redis.call('TIME')
  now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
local start = now - (now % window)
local cur_key = KEYS[1] .. ':' .. start
local prev_key = KEYS[1] .. ':' .. (start - window)
local cur = tonumber(redis.call('GET', cur_key) or '0')
local prev = tonumber(redis.call('GET', prev_key) or '0')
local elapsed = now - start
local count = cur + prev * (window - elapsed) / window
if count + 1 <= limit then
  redis.call('INCR', cur_key)
  redis.call('PEXPIRE', cur_key, window * 2)
  return { 1, math.floor(limit - count - 1), 0 }
end
local wait
if cur + 1 > limit or prev == 0 then
  wait = window - elapsed
else
  wait = window - (limit - 1 - cur) * window / prev - elapsed
end
return { 0, 0, math.max(1, math.ceil(wait / 1000)) }
`;
