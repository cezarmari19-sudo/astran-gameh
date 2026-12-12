// Host LIVE (prototip): pastreaza VM-ul intre cadre. Refoloseste helperele si limitele din host_wasm.cpp.
// Flux: astran_live_start -> astran_live_step(dt) la fiecare cadru -> astran_live_stop. Rezultatele se elibereaza cu free().
#include "host_wasm.cpp"

static lua_State* g_L = nullptr;
static lua_State* g_T = nullptr; // are functia step(dt) in varful stivei
static MemState g_mem;

static char* takeOutput()
{
    char* out = (char*)std::malloc(g_out.size() + 1);
    if (out)
        std::memcpy(out, g_out.c_str(), g_out.size() + 1);
    return out;
}

extern "C" void astran_live_stop()
{
    if (g_L)
        lua_close(g_L);
    g_L = g_T = nullptr;
}

static bool liveStart(const std::string& input, const std::string& prelude, const std::string& capsArg,
                      const std::string& entry, long timeoutMs, size_t memMB)
{
    std::vector<SourceFile> files;
    std::string err;
    if (!parseInput(input, files, err))
        return emit("error", err), false;
    size_t entryIndex = files.size();
    for (size_t i = 0; i < files.size(); i++)
        if (files[i].name == entry)
            entryIndex = i;
    if (entryIndex == files.size())
        return emit("error", "missing entry script '" + entry + "'"), false;

    g_mem = MemState();
    g_mem.limit = memMB * 1024 * 1024;
    g_L = lua_newstate(allocator, &g_mem);
    if (!g_L)
        return emit("error", "cannot create VM"), false;
    luaL_openlibs(g_L);
    lua_pushcfunction(g_L, luaPrint, "print");
    lua_setglobal(g_L, "print");
    lua_pushcfunction(g_L, luaWarn, "warn");
    lua_setglobal(g_L, "warn");
    std::set<std::string> caps = parseCaps(capsArg);
    caps.insert("core");
    caps.insert("live");
    pushCapsTable(g_L, caps);
    luaL_sandbox(g_L);
    g_T = lua_newthread(g_L);
    luaL_sandboxthread(g_T);
    lua_callbacks(g_L)->interrupt = onInterrupt;

    if (!loadChunk(g_T, prelude, "=prelude", err) || !loadChunk(g_T, files[entryIndex].source, "=" + entry, err))
        return emit("error", err), false;
    lua_pushcfunction(g_T, luaEmit, "emit");
    lua_createtable(g_T, 0, (int)files.size());
    for (size_t i = 0; i < files.size(); i++)
    {
        if (i == entryIndex)
            continue;
        if (!loadChunk(g_T, files[i].source, "=" + files[i].name, err))
            return emit("error", err), false;
        lua_setfield(g_T, -2, files[i].name.c_str());
    }
    g_deadline = Clock::now() + std::chrono::milliseconds(timeoutMs);
    if (lua_pcall(g_T, 3, 1, 0) != 0 || !lua_isfunction(g_T, -1))
    {
        const char* m = lua_tostring(g_T, -1);
        return emit("error", m ? m : "live mode unavailable"), false;
    }
    return true;
}

extern "C" char* astran_live_start(const char* bundle, int bundleLen, const char* prelude, int preludeLen,
                                   const char* caps, const char* entry, int timeoutMs, int memMB)
{
    astran_live_stop();
    g_out.clear();
    g_printBytes = 0;
    if (!bundle || !prelude || !caps || !entry || bundleLen < 0 || preludeLen <= 0 || timeoutMs <= 0 || memMB <= 0)
        emit("error", "invalid sandbox arguments");
    else if (!liveStart(std::string(bundle, (size_t)bundleLen), std::string(prelude, (size_t)preludeLen), caps, entry, timeoutMs, (size_t)memMB))
        astran_live_stop();
    return takeOutput();
}

extern "C" char* astran_live_step(double dt, int timeoutMs)
{
    g_out.clear();
    g_printBytes = 0;
    if (!g_T)
    {
        emit("error", "live session not started");
        return takeOutput();
    }
    g_deadline = Clock::now() + std::chrono::milliseconds(timeoutMs);
    lua_pushvalue(g_T, -1);
    lua_pushnumber(g_T, dt);
    if (lua_pcall(g_T, 1, 0, 0) != 0)
    {
        const char* m = lua_tostring(g_T, -1);
        emit("error", m ? m : "runtime error");
        astran_live_stop();
    }
    return takeOutput();
}
