// DshNative.cpp - native ICAPI bridge inside CAXA 3D (vtable / early binding)
//
// The ICAPI objects are dual interfaces. Their IDispatch::Invoke insists on
// loading a type library that is not installed on this machine
// ({6EE9ED93-...} 12.0), so every call goes through the vtable instead —
// the same path the .NET addin samples use.
//
// All ICAPI calls run on CAXA's main STA: the pipe thread posts a message to a
// hidden window created on that thread and waits for the result.

#include <windows.h>
#include <oaidl.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>

// MinGW.org 没有 strtok_r，用单线程版替代
#ifndef _WIN32_STRTOK_R_DEF
static char* dsh_strtok_r(char* s, const char* d, char** save){ (void)save; return strtok(s, d); }
#define strtok_r dsh_strtok_r
#define _WIN32_STRTOK_R_DEF
#endif

void DshLog(const char* fmt, ...);
void DshHookMark(const char* tag);

// ---------------------------------------------------------------- IIDs ------
static const GUID IID_IZBaseApp  = { 0xa5b9af7d,0x228b,0x4ed1,{0xba,0x42,0xd5,0x13,0x18,0xf7,0xea,0x20} };
static const GUID IID_IZSceneDoc = { 0x3845c6da,0x89d6,0x43f7,{0x8b,0x10,0x4b,0xe3,0x6e,0x0e,0x75,0x8b} };
static const GUID IID_IZPart     = { 0xf20f2411,0x05c4,0x4ca6,{0xb2,0xb4,0x5d,0xb2,0x95,0x31,0xed,0xd7} };
static const GUID IID_IZPartFeatureMgr = { 0x26d70b9b,0x291b,0x4727,{0x9d,0xa1,0xe2,0xd7,0xee,0xc1,0xfa,0x27} };

// vtable slots (enumerated from ICApiIronCAD.tlb, IUnknown+IDispatch included)
#define SLOT_SITE_GETAPP        7
#define SLOT_APP_OPENDOCS      14
#define SLOT_APP_OPENFILE2     30
#define SLOT_APP_GETACTIVEDOC   11
#define SLOT_APP_SETACTIVEDOC   12
#define SLOT_SCENE_WINDOWMGR    35
#define SLOT_WM_ACTIVEPANE      12
#define SLOT_PANE_SMOOTHEDGES   23
#define SLOT_PANE_EDGEDRAW       8
#define SLOT_PANE_DRAWSTYLE     10
#define SLOT_PANE_CAMERA        13
#define SLOT_PANE_GETRECT       17
#define SLOT_PANE_FITGEOM       18
#define SLOT_CAM_PERSPECTIVE     7
#define SLOT_CAM_FOV             9
#define SLOT_CAM_POSITION       11
#define SLOT_CAM_DIRECTION      13
#define SLOT_CAM_UP             15
#define SLOT_PART_ACTIVEBODIES  50
#define SLOT_SCENE_CREATEPROFILE 22
#define SLOT_PROFILE_CREATELINES 22
#define SLOT_PROFILE_CURVECOUNT  17
#define SLOT_PROFILE_CURVEIDS     9
#define SLOT_PROFILE_DELCURVE    13
#define SLOT_PROFILE_CREATEARC   28
#define SLOT_PROFILE_CREATELINE  29
#define SLOT_PROFILE_CREATECIRCLE 26
#define SLOT_FM_EXTRUDE          11
#define SLOT_FM_SPIN             17
#define SLOT_PT_SETX             12
#define SLOT_PT_SETY              8
#define SLOT_PT_SETZ             10
#define SLOT_APP_SETACTIVEDOC    12
#define SLOT_APP_CREATENEWDOC  66
#define SLOT_SCENE_BLOCK       13
#define SLOT_SCENE_CYL         14
#define SLOT_SCENE_SPHERE      16
#define SLOT_SCENE_EXPORTIMAGE 41
#define SLOT_SCENE_SAVEAS      43
#define SLOT_PART_EXPORT       15
#define SLOT_SCENE_CREATEPART   9
#define SLOT_PART_UPDATE        7
#define SLOT_FM_CREATEBLOCK    19
#define SLOT_FM_CREATECYL      20
#define SLOT_FM_CREATECONE     21
#define SLOT_FM_CREATESPHERE   22
#define SLOT_PART_BOOLEAN       13
#define SLOT_PART_GETBODY        8
#define SLOT_BODY_GETEDGEIDS     9
#define SLOT_BODY_GETBBOX       13
#define SLOT_FM_CHAMFER         15
#define SLOT_FM_BLEND           13

// enumerations
#define Z_SCENE             1
#define Z_IMAGE_PNG         8
#define Z_LINKS_SAVE_ALL    1
#define Z_MODEL_IGES        2
#define Z_MODEL_STEP        3
#define Z_MODEL_STL        12

// ---------------------------------------------------------------- state ------
#define MAX_PARTS 128

static HWND   g_hwnd = NULL;
static wchar_t g_pipeName[256] = {0};
static void* g_sketchProfile = NULL;
static volatile LONG g_wedged = 0;        // UI thread stuck
static volatile LONG g_disabledMask = 0;  // circuit breaker bits
static HANDLE g_evt = NULL;
static void*  g_app = NULL;       // IZBaseApp*
static void*  g_doc = NULL;       // IZDoc*
static void*  g_scene = NULL;     // IZSceneDoc*
static void*  g_parts[MAX_PARTS]; // IZPart*
static int    g_partCount = 0;

static char   g_cmd[8192];
static char   g_resp[8192];
static CRITICAL_SECTION g_lock;

#define WM_APP_CMD (WM_APP + 1)
#define WNDCLASS_NAME L"DshBridgeWnd"

// -------------------------------------------------------------- helpers -----
static inline void* VtSlot(void* obj, int slot) { return (*(void***)obj)[slot]; }

static void* QI(void* obj, const GUID& iid)
{
    void* p = NULL;
    if (obj && SUCCEEDED(((IUnknown*)obj)->QueryInterface(iid, (void**)&p))) return p;
    return NULL;
}

static BSTR MakeBstr(const char* utf8)
{
    if (!utf8) utf8 = "";
    int n = MultiByteToWideChar(CP_UTF8, 0, utf8, -1, NULL, 0);
    wchar_t* w = (wchar_t*)malloc(n * sizeof(wchar_t));
    if (!w) return NULL;
    MultiByteToWideChar(CP_UTF8, 0, utf8, -1, w, n);
    BSTR b = SysAllocString(w);
    free(w);
    return b;
}

static VARIANT MakePoint(double x, double y, double z)
{
    VARIANT v;
    VariantInit(&v);
    SAFEARRAY* sa = SafeArrayCreateVector(VT_R8, 0, 3);
    double* p = NULL;
    SafeArrayAccessData(sa, (void**)&p);
    p[0] = x; p[1] = y; p[2] = z;
    SafeArrayUnaccessData(sa);
    v.vt = VT_ARRAY | VT_R8;
    v.parray = sa;
    return v;
}

static void SetResp(const char* fmt, ...)
{
    va_list ap; va_start(ap, fmt);
    vsnprintf(g_resp, sizeof(g_resp) - 1, fmt, ap);
    va_end(ap);
    g_resp[sizeof(g_resp) - 1] = 0;
}


// 把 GetEdgeIds 返回的数组转成 VT_I4 数组，接口要的是整型边 ID
static VARIANT ToLongArray(VARIANT src, long* outN, char* info, int cap, long limit)
{
    VARIANT dst; VariantInit(&dst); *outN = 0;
    if (!(src.vt & VT_ARRAY) || !src.parray) { snprintf(info, cap, "vt=0x%X noarray", (unsigned)src.vt); return dst; }
    long lo = 0, hi = -1;
    SafeArrayGetLBound(src.parray, 1, &lo);
    SafeArrayGetUBound(src.parray, 1, &hi);
    long n = hi - lo + 1;
    if (n <= 0) { snprintf(info, cap, "empty"); return dst; }
    if (limit > 0 && n > limit) n = limit;
    SAFEARRAY* sa = SafeArrayCreateVector(VT_I4, 0, n);
    VARTYPE et = (VARTYPE)(src.vt & VT_TYPEMASK);
    if (et == VT_VARIANT) {
        VARIANT* p = NULL;
        if (SUCCEEDED(SafeArrayAccessData(src.parray, (void**)&p))) {
            for (long i = 0; i < n; i++) { long v = (long)p[i].lVal; SafeArrayPutElement(sa, &i, &v); }
            SafeArrayUnaccessData(src.parray);
        }
    } else {
        long* p = NULL;
        if (SUCCEEDED(SafeArrayAccessData(src.parray, (void**)&p))) {
            for (long i = 0; i < n; i++) { long v = p[i]; SafeArrayPutElement(sa, &i, &v); }
            SafeArrayUnaccessData(src.parray);
        }
    }
    dst.vt = VT_ARRAY | VT_I4;
    dst.parray = sa;
    *outN = n;
    snprintf(info, cap, "vt=0x%X elem=0x%X n=%ld", (unsigned)src.vt, (unsigned)et, n);
    return dst;
}


// ------------------------------------------------------------ vtable types --
typedef HRESULT (STDMETHODCALLTYPE *PFN_SiteGetApp)(void* self, void** app);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetOpenDocs)(void* self, long* n);
typedef HRESULT (STDMETHODCALLTYPE *PFN_OpenFile2)(void* self, BSTR path, VARIANT_BOOL readOnly, VARIANT_BOOL visible, VARIANT_BOOL* alreadyOpen, void** doc);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetActiveDoc)(void* self, VARIANT* doc);
typedef HRESULT (STDMETHODCALLTYPE *PFN_SetActiveDoc)(void* self, VARIANT doc);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetActiveBodies)(void* self, VARIANT_BOOL force, VARIANT* bodies);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetObj)(void* self, void** out);
typedef HRESULT (STDMETHODCALLTYPE *PFN_SetBool)(void* self, VARIANT_BOOL v);
typedef HRESULT (STDMETHODCALLTYPE *PFN_SetLong)(void* self, long v);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetRect)(void* self, long* l, long* t, long* r, long* b);
typedef HRESULT (STDMETHODCALLTYPE *PFN_Fit)(void* self);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetVar)(void* self, VARIANT* v);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetBool)(void* self, VARIANT_BOOL* v);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetDbl)(void* self, double* v);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateProfile)(void* self, void** profile);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateLines)(void* self, VARIANT pts, VARIANT* ids);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetCurvesCount)(void* self, long* n);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetCurveIds)(void* self, VARIANT* ids);
typedef HRESULT (STDMETHODCALLTYPE *PFN_DelCurve)(void* self, long id);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateLine)(void* self, VARIANT p1, VARIANT p2, long wantId, long* outId);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateArc)(void* self, VARIANT center, double r, double a0, double a1, long wantId, long* outId);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateCircle)(void* self, VARIANT center, double r, long wantId, long* outId);
typedef HRESULT (STDMETHODCALLTYPE *PFN_Extrude)(void* self, int op, VARIANT_BOOL sheet, double fwd, double back, double taper, void* profile, int relType, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_Spin)(void* self, int op, VARIANT_BOOL sheet, void* profile, int relType, double angle, VARIANT_BOOL rev, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_SetD)(void* self, double v);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateNewDoc)(void* self, int type, VARIANT_BOOL inter,
                                                      VARIANT_BOOL useTpl, BSTR tmpl,
                                                      VARIANT_BOOL visible, void** doc);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateBlock)(void* self, VARIANT p1, VARIANT p2, void** part);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateCyl)(void* self, double r, double h, VARIANT pt, VARIANT vec, void** part);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreateSphere)(void* self, double r, VARIANT c, void** part);
typedef HRESULT (STDMETHODCALLTYPE *PFN_ExportImage)(void* self, BSTR path, int fmt, long w, long h, VARIANT_BOOL fit);
typedef HRESULT (STDMETHODCALLTYPE *PFN_SaveAs)(void* self, BSTR path, int links, VARIANT_BOOL overwrite);
typedef HRESULT (STDMETHODCALLTYPE *PFN_PartExport)(void* self, BSTR path, int modelType);
typedef HRESULT (STDMETHODCALLTYPE *PFN_CreatePart)(void* self, void** part);
typedef HRESULT (STDMETHODCALLTYPE *PFN_PartUpdate)(void* self);
typedef HRESULT (STDMETHODCALLTYPE *PFN_FMBlock)(void* self, VARIANT p1, VARIANT p2, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_FMCyl)(void* self, double r, double h, VARIANT pt, VARIANT vec, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_FMCone)(void* self, double r, double h, double semi, VARIANT pt, VARIANT vec, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_FMSphere)(void* self, double r, VARIANT c, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_Boolean)(void* self, void* tool, int op, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetBody)(void* self, void** body);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetEdgeIds)(void* self, VARIANT* ids);
typedef HRESULT (STDMETHODCALLTYPE *PFN_GetBBox)(void* self, VARIANT* box);
typedef HRESULT (STDMETHODCALLTYPE *PFN_Chamfer)(void* self, VARIANT ids, double l, double r, VARIANT_BOOL rev, void** feat);
typedef HRESULT (STDMETHODCALLTYPE *PFN_Blend)(void* self, VARIANT ids, double radius, void** feat);

// 用 GetActiveBodies 取 body（GetBody 实测会让 CAXA 崩溃）
static IUnknown* FirstBody(void* part, char* info, int cap)
{
    VARIANT arr; VariantInit(&arr);
    HRESULT hr = ((PFN_GetActiveBodies)VtSlot(part, SLOT_PART_ACTIVEBODIES))(part, VARIANT_TRUE, &arr);
    IUnknown* body = NULL;
    long n = 0;
    if (SUCCEEDED(hr) && (arr.vt & VT_ARRAY) && arr.parray)
    {
        long lo = 0, hi = -1;
        SafeArrayGetLBound(arr.parray, 1, &lo);
        SafeArrayGetUBound(arr.parray, 1, &hi);
        n = hi - lo + 1;
        if (n > 0)
        {
            long idx = lo;
            if (FAILED(SafeArrayGetElement(arr.parray, &idx, &body)) || !body) body = NULL;
        }
    }
    snprintf(info, cap, "hr=0x%08X vt=0x%X n=%ld body=%p", (unsigned)hr, (unsigned)arr.vt, n, body);
    VariantClear(&arr);
    return body;
}


#define DSH_DEG2RAD 0.017453292519943295
static int MakeZPtVar(double x, double y, VARIANT* out)
{
    SAFEARRAY* sa = SafeArrayCreateVector(VT_R8, 0, 2);
    if (!sa) return 0;
    long i0 = 0, i1 = 1;
    SafeArrayPutElement(sa, &i0, &x);
    SafeArrayPutElement(sa, &i1, &y);
    VariantInit(out);
    out->vt = VT_ARRAY | VT_R8;
    out->parray = sa;
    return 1;
}

static int VariantTo3(VARIANT v, double* out3)
{
    out3[0]=out3[1]=out3[2]=0;
    if (!(v.vt & VT_ARRAY) || !v.parray) return 0;
    long lo=0, hi=-1;
    SafeArrayGetLBound(v.parray,1,&lo); SafeArrayGetUBound(v.parray,1,&hi);
    if (hi-lo+1 < 3) return 0;
    VARTYPE et = (VARTYPE)(v.vt & VT_TYPEMASK);
    if (et == VT_R8) { double* p=NULL; if (SUCCEEDED(SafeArrayAccessData(v.parray,(void**)&p))) { for(int i=0;i<3;i++) out3[i]=p[i]; SafeArrayUnaccessData(v.parray); return 1; } }
    else { for(int i=0;i<3;i++){ long li=lo+i; VARIANT e; VariantInit(&e); if(SUCCEEDED(SafeArrayGetElement(v.parray,&li,&e)) && e.vt==VT_R8) out3[i]=e.dblVal; VariantClear(&e);} return 1; }
    return 0;
}

// ------------------------------------------------------------- commands -----
static int RiskBit(const char* cmd);
static int IsDisabled(const char* cmd);
static void DisableClass(int bit);
static DWORD TimeoutFor(const char* cmd);

void ExecCommand(char* line)
{
    char* save = NULL;
    char* cmd = strtok_r(line, "|", &save);
    if (!cmd) { SetResp("ERR|empty"); return; }

    if (_stricmp(cmd, "ping") == 0) { SetResp("OK|pong"); return; }

    if (_stricmp(cmd, "status") == 0)
    {
        long n = -1;
        if (g_app)
        {
            HRESULT hr = ((PFN_GetOpenDocs)VtSlot(g_app, SLOT_APP_OPENDOCS))(g_app, &n);
            if (FAILED(hr)) SetResp("ERR|GetOpenDocsCount hr=0x%08X", hr);
            else SetResp("OK|docs=%ld;scene=%d;parts=%d;wedged=%ld;disabled=%ld", n, g_scene ? 1 : 0, g_partCount, (long)g_wedged, (long)g_disabledMask);
            return;
        }
        SetResp("OK|docs=-1;scene=0;parts=0;wedged=%ld", (long)g_wedged);
        return;
    }

    if (_stricmp(cmd, "new_scene") == 0)
    {
        if (!g_app) { SetResp("ERR|no app"); return; }
        const char* visTok = strtok_r(NULL, "|", &save);
        int wantVisible = visTok && (atoi(visTok) != 0 || _stricmp(visTok, "vis") == 0);
        void* doc = NULL;
        HRESULT hr = ((PFN_CreateNewDoc)VtSlot(g_app, SLOT_APP_CREATENEWDOC))(
            g_app, Z_SCENE, VARIANT_FALSE, VARIANT_TRUE, NULL, wantVisible ? VARIANT_TRUE : VARIANT_FALSE, &doc);
        DshLog("new_scene visible=%d hr=0x%08X", wantVisible, hr);
        if (FAILED(hr) || !doc) { SetResp("ERR|CreateNewDoc hr=0x%08X", hr); return; }
        g_doc = doc;
        g_scene = QI(doc, IID_IZSceneDoc);
        g_partCount = 0;
        if (!g_scene) { SetResp("ERR|doc is not IZSceneDoc"); return; }
        SetResp("OK|created");
        return;
    }

    if (_stricmp(cmd, "block") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        double x1 = atof(strtok_r(NULL, "|", &save)), y1 = atof(strtok_r(NULL, "|", &save)), z1 = atof(strtok_r(NULL, "|", &save));
        double x2 = atof(strtok_r(NULL, "|", &save)), y2 = atof(strtok_r(NULL, "|", &save)), z2 = atof(strtok_r(NULL, "|", &save));
        VARIANT p1 = MakePoint(x1, y1, z1), p2 = MakePoint(x2, y2, z2);
        void* part = NULL;
        HRESULT hr = ((PFN_CreatePart)VtSlot(g_scene, SLOT_SCENE_CREATEPART))(g_scene, &part);
        if (FAILED(hr) || !part) { VariantClear(&p1); VariantClear(&p2); SetResp("ERR|CreatePart hr=0x%08X", hr); return; }
        void* fm = QI(part, IID_IZPartFeatureMgr);
        if (!fm) { VariantClear(&p1); VariantClear(&p2); SetResp("ERR|no IZPartFeatureMgr"); return; }
        void* feat = NULL;
        hr = ((PFN_FMBlock)VtSlot(fm, SLOT_FM_CREATEBLOCK))(fm, p1, p2, &feat);
        VariantClear(&p1); VariantClear(&p2);
        if (FAILED(hr)) { SetResp("ERR|CreateBlock hr=0x%08X", hr); return; }
        ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);


        void* p = QI(part, IID_IZPart);
        if (g_partCount < MAX_PARTS) g_parts[g_partCount++] = p ? p : part;
        SetResp("OK|part=%d", g_partCount - 1);
        return;
    }

    if (_stricmp(cmd, "cyl") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        double r = atof(strtok_r(NULL, "|", &save)), h = atof(strtok_r(NULL, "|", &save));
        double px = atof(strtok_r(NULL, "|", &save)), py = atof(strtok_r(NULL, "|", &save)), pz = atof(strtok_r(NULL, "|", &save));
        double vx = atof(strtok_r(NULL, "|", &save)), vy = atof(strtok_r(NULL, "|", &save)), vz = atof(strtok_r(NULL, "|", &save));
        VARIANT pt = MakePoint(px, py, pz), vec = MakePoint(vx, vy, vz);
        void* part = NULL;
        HRESULT hr = ((PFN_CreatePart)VtSlot(g_scene, SLOT_SCENE_CREATEPART))(g_scene, &part);
        if (FAILED(hr) || !part) { VariantClear(&pt); VariantClear(&vec); SetResp("ERR|CreatePart hr=0x%08X", hr); return; }
        void* fm = QI(part, IID_IZPartFeatureMgr);
        if (!fm) { VariantClear(&pt); VariantClear(&vec); SetResp("ERR|no IZPartFeatureMgr"); return; }
        void* feat = NULL;
        hr = ((PFN_FMCyl)VtSlot(fm, SLOT_FM_CREATECYL))(fm, r, h, pt, vec, &feat);
        VariantClear(&pt); VariantClear(&vec);
        if (FAILED(hr)) { SetResp("ERR|CreateCylinder hr=0x%08X", hr); return; }
        ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);
        void* p = QI(part, IID_IZPart);
        if (g_partCount < MAX_PARTS) g_parts[g_partCount++] = p ? p : part;
        SetResp("OK|part=%d", g_partCount - 1);
        return;
    }

    if (_stricmp(cmd, "cone") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        double r = atof(strtok_r(NULL, "|", &save)), h = atof(strtok_r(NULL, "|", &save)), semi = atof(strtok_r(NULL, "|", &save));
        double px = atof(strtok_r(NULL, "|", &save)), py = atof(strtok_r(NULL, "|", &save)), pz = atof(strtok_r(NULL, "|", &save));
        double vx = atof(strtok_r(NULL, "|", &save)), vy = atof(strtok_r(NULL, "|", &save)), vz = atof(strtok_r(NULL, "|", &save));
        VARIANT pt = MakePoint(px, py, pz), vec = MakePoint(vx, vy, vz);
        void* part = NULL;
        HRESULT hr = ((PFN_CreatePart)VtSlot(g_scene, SLOT_SCENE_CREATEPART))(g_scene, &part);
        if (FAILED(hr) || !part) { VariantClear(&pt); VariantClear(&vec); SetResp("ERR|CreatePart hr=0x%08X", hr); return; }
        void* fm = QI(part, IID_IZPartFeatureMgr);
        if (!fm) { VariantClear(&pt); VariantClear(&vec); SetResp("ERR|no IZPartFeatureMgr"); return; }
        void* feat = NULL;
        hr = ((PFN_FMCone)VtSlot(fm, SLOT_FM_CREATECONE))(fm, r, h, semi, pt, vec, &feat);
        VariantClear(&pt); VariantClear(&vec);
        if (FAILED(hr)) { SetResp("ERR|CreateCone hr=0x%08X", hr); return; }
        ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);
        void* p = QI(part, IID_IZPart);
        if (g_partCount < MAX_PARTS) g_parts[g_partCount++] = p ? p : part;
        SetResp("OK|part=%d", g_partCount - 1);
        return;
    }

    if (_stricmp(cmd, "sphere") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        double r = atof(strtok_r(NULL, "|", &save));
        double cx = atof(strtok_r(NULL, "|", &save)), cy = atof(strtok_r(NULL, "|", &save)), cz = atof(strtok_r(NULL, "|", &save));
        VARIANT c = MakePoint(cx, cy, cz);
        void* part = NULL;
        HRESULT hr = ((PFN_CreatePart)VtSlot(g_scene, SLOT_SCENE_CREATEPART))(g_scene, &part);
        if (FAILED(hr) || !part) { VariantClear(&c); SetResp("ERR|CreatePart hr=0x%08X", hr); return; }
        void* fm = QI(part, IID_IZPartFeatureMgr);
        if (!fm) { VariantClear(&c); SetResp("ERR|no IZPartFeatureMgr"); return; }
        void* feat = NULL;
        hr = ((PFN_FMSphere)VtSlot(fm, SLOT_FM_CREATESPHERE))(fm, r, c, &feat);
        VariantClear(&c);
        if (FAILED(hr)) { SetResp("ERR|CreateSphere hr=0x%08X", hr); return; }
        ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);
        void* p = QI(part, IID_IZPart);
        if (g_partCount < MAX_PARTS) g_parts[g_partCount++] = p ? p : part;
        SetResp("OK|part=%d", g_partCount - 1);
        return;
    }

    if (_stricmp(cmd, "export") == 0)
    {
        int idx = atoi(strtok_r(NULL, "|", &save));
        const char* path = strtok_r(NULL, "|", &save);
        const char* kind = strtok_r(NULL, "|", &save);
        if (idx < 0 || idx >= g_partCount) { SetResp("ERR|bad part %d", idx); return; }
        int mt = Z_MODEL_STEP;
        if (kind && _stricmp(kind, "stl") == 0) mt = Z_MODEL_STL;
        if (kind && _stricmp(kind, "iges") == 0) mt = Z_MODEL_IGES;
        BSTR b = MakeBstr(path);
        HRESULT hr = ((PFN_PartExport)VtSlot(g_parts[idx], SLOT_PART_EXPORT))(g_parts[idx], b, mt);
        SysFreeString(b);
        SetResp(FAILED(hr) ? "ERR|Export hr=0x%08X" : "OK|exported", hr);
        return;
    }

    if (_stricmp(cmd, "image") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        const char* path = strtok_r(NULL, "|", &save);
        long w = atol(strtok_r(NULL, "|", &save));
        long h = atol(strtok_r(NULL, "|", &save));
        BSTR b = MakeBstr(path);
        HRESULT hr = ((PFN_ExportImage)VtSlot(g_scene, SLOT_SCENE_EXPORTIMAGE))(g_scene, b, Z_IMAGE_PNG, w, h, VARIANT_TRUE);
        SysFreeString(b);
        SetResp(FAILED(hr) ? "ERR|ExportImage hr=0x%08X" : "OK|image", hr);
        return;
    }

    if (RiskBit(cmd) >= 0)
    {
        // 默认禁用：这些路径会调用 IZPart::GetBody，实测会让 CAXA 崩溃
        char tmp[MAX_PATH] = {0}, flag[MAX_PATH + 48];
        GetTempPathA(MAX_PATH, tmp);
        _snprintf(flag, sizeof(flag) - 1, "%scaxa-dsh-allow-risky", tmp);
        if (GetFileAttributesA(flag) == INVALID_FILE_ATTRIBUTES)
        {
            SetResp("ERR|%s disabled: IZPart::GetBody crashes CAXA; create %s to enable at your own risk", cmd, flag);
            return;
        }
    }


    if (_stricmp(cmd, "bindname") == 0)
    {
        if (!g_app) { SetResp("ERR|no app"); return; }
        const char* name = strtok_r(NULL, "|", &save);
        if (!name) { SetResp("ERR|need name"); return; }
        BSTR b = MakeBstr(name);
        VARIANT v; VariantInit(&v);
        typedef HRESULT (STDMETHODCALLTYPE *PFN_ByOpenDocName)(void*, BSTR, VARIANT*);
        HRESULT hr = ((PFN_ByOpenDocName)VtSlot(g_app, 9))(g_app, b, &v);
        SysFreeString(b);
        DshLog("bindname '%s' hr=0x%08X vt=%d", name, hr, v.vt);
        DshLog("  raw: disp=%p unk=%p", (void*)v.pdispVal, (void*)v.punkVal);
        if ((v.vt & VT_BYREF) && v.pvarVal) DshLog("  byref target vt=%d disp=%p", v.pvarVal->vt, (void*)v.pvarVal->pdispVal);
        void* doc = NULL;
        VARIANT* pv = &v;
        if ((v.vt & VT_BYREF) && v.pvarVal) pv = v.pvarVal;
        if (pv->vt == VT_DISPATCH && pv->pdispVal) doc = pv->pdispVal;
        else if (pv->vt == VT_UNKNOWN && pv->punkVal) doc = pv->punkVal;
        if (!doc && v.pdispVal && v.vt != VT_EMPTY && v.vt != VT_NULL) doc = (void*)v.pdispVal;
        if (!doc && (v.vt & VT_BYREF) && v.pvarVal && v.pvarVal->pdispVal) doc = (void*)v.pvarVal->pdispVal;
        VariantClear(&v);
        if (!doc) { SetResp("ERR|not found hr=0x%08X", hr); return; }
        g_doc = doc;
        g_scene = QI(doc, IID_IZSceneDoc);
        g_partCount = 0;
        SetResp(g_scene ? "OK|bound" : "ERR|doc is not a scene");
        return;
    }

    if (_stricmp(cmd, "bind") == 0)
    {
        if (!g_app) { SetResp("ERR|no app"); return; }

        void* doc = NULL;
        HRESULT hr = E_FAIL;

        // 方式1：GetOpenDocs 集合取第一个（slot 8，无参数，retval）
        {
            VARIANT docs; VariantInit(&docs);
            typedef HRESULT (STDMETHODCALLTYPE *PFN_GetOpenDocsColl)(void*, VARIANT*);
            hr = ((PFN_GetOpenDocsColl)VtSlot(g_app, 8))(g_app, &docs);
            DshLog("bind: GetOpenDocs hr=0x%08X vt=%d", hr, docs.vt);
            if (SUCCEEDED(hr))
            {
                if ((docs.vt & VT_ARRAY) && docs.parray)
                {
                    long lo = 0, hi = -1;
                    SafeArrayGetLBound(docs.parray, 1, &lo);
                    SafeArrayGetUBound(docs.parray, 1, &hi);
                    if (hi >= lo)
                    {
                        VARIANT e; VariantInit(&e);
                        long idx = lo;
                        if (SUCCEEDED(SafeArrayGetElement(docs.parray, &idx, &e)))
                        {
                            if (e.vt == VT_DISPATCH && e.pdispVal) doc = e.pdispVal;
                            else if (e.vt == VT_UNKNOWN && e.punkVal) doc = e.punkVal;
                            VariantClear(&e);
                        }
                    }
                }
                else if (docs.vt == VT_DISPATCH && docs.pdispVal) doc = docs.pdispVal;
                else if (docs.vt == VT_UNKNOWN && docs.punkVal) doc = docs.punkVal;
            }
            VariantClear(&docs);
        }

        // 方式2：ActiveDoc
        if (!doc)
        {
            VARIANT v; VariantInit(&v);
            hr = ((PFN_GetActiveDoc)VtSlot(g_app, SLOT_APP_GETACTIVEDOC))(g_app, &v);
            if (v.vt == VT_DISPATCH && v.pdispVal) doc = v.pdispVal;
            else if (v.vt == VT_UNKNOWN && v.punkVal) doc = v.punkVal;
            VariantClear(&v);
        }

        if (!doc) { SetResp("ERR|no doc (hr=0x%08X)", hr); return; }
        g_doc = doc;
        g_scene = QI(doc, IID_IZSceneDoc);
        g_partCount = 0;
        SetResp(g_scene ? "OK|bound" : "ERR|doc is not a scene");
        return;
    }

    if (_stricmp(cmd, "activedoc") == 0)
    {
        if (!g_app) { SetResp("ERR|no app"); return; }
        VARIANT v; VariantInit(&v);
        HRESULT hr = ((PFN_GetActiveDoc)VtSlot(g_app, SLOT_APP_GETACTIVEDOC))(g_app, &v);
        void* p = NULL;
        if (v.vt == VT_DISPATCH && v.pdispVal) p = v.pdispVal;
        else if (v.vt == VT_UNKNOWN && v.punkVal) p = v.punkVal;
        SetResp("OK|hr=0x%08X vt=%d ptr=%p isScene=%d", hr, v.vt, p, (p && p == g_doc) ? 1 : 0);
        VariantClear(&v);
        return;
    }

    if (_stricmp(cmd, "setactivedoc") == 0)
    {
        if (!g_app || !g_doc) { SetResp("ERR|no doc"); return; }
        IDispatch* d = NULL;
        if (FAILED(((IUnknown*)g_doc)->QueryInterface(IID_IDispatch, (void**)&d)) || !d) { SetResp("ERR|doc has no IDispatch"); return; }
        VARIANT v; VariantInit(&v); v.vt = VT_DISPATCH; v.pdispVal = d;
        HRESULT hr = ((PFN_SetActiveDoc)VtSlot(g_app, SLOT_APP_SETACTIVEDOC))(g_app, v);
        d->Release();
        SetResp(FAILED(hr) ? "ERR|set_ActiveDoc hr=0x%08X" : "OK|active", hr);
        return;
    }

    if (_stricmp(cmd, "prism") == 0 || _stricmp(cmd, "spin") == 0)
    {
        int isSpin = (cmd[0] == 's' || cmd[0] == 'S');
        // prism|x1,y1;x2,y2;...|height|op   (op: 1=unite 2=subtract 3=intersect)
        const char* pts = strtok_r(NULL, "|", &save);
        double height = atof(strtok_r(NULL, "|", &save));
        const char* opTok = strtok_r(NULL, "|", &save);
        int op = opTok ? atoi(opTok) : 1;
        const char* tgtTok = strtok_r(NULL, "|", &save);
        int tgt = tgtTok ? atoi(tgtTok) : -1;
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        if (!pts) { SetResp("ERR|bad args"); return; }

        static const GUID CLSID_Pt = { 0x357b408a,0x818c,0x4b61,{0x85,0xa3,0xfa,0x62,0xf8,0xe3,0x3a,0xa5} };
        static const GUID IID_Pt   = { 0x40bc3948,0xc4ae,0x4869,{0x95,0xdb,0x84,0x31,0x7e,0x86,0x26,0x81} };

        int n = 1;
        for (const char* p = pts; *p; p++) if (*p == ';') n++;
        if (n > 200) { SetResp("ERR|too many points"); return; }

        // 逐段构建轮廓：点→CreateLine，a:cx,cy,r,a0,a1（度）→CreateArc
        void* profile = NULL;
        HRESULT hr = ((PFN_CreateProfile)VtSlot(g_scene, SLOT_SCENE_CREATEPROFILE))(g_scene, &profile);
        if (FAILED(hr) || !profile) { SetResp("ERR|CreateProfile hr=0x%08X", hr); return; }

        long nc = 0, nseg = 0, narc = 0, ncirc = 0;
        {
            char buf[8192];
            strncpy(buf, pts, sizeof(buf) - 1); buf[sizeof(buf) - 1] = 0;
            char* s2 = NULL;
            char* tok = strtok_r(buf, ";", &s2);
            double px = 0, py = 0;
            int havePrev = 0;
            while (tok)
            {
                if (tok[0] == 0x61 && tok[1] == 0x3a)
                {
                    double cx = 0, cy = 0, rr = 0, a0 = 0, a1 = 0;
                    if (sscanf(tok + 2, "%lf,%lf,%lf,%lf,%lf", &cx, &cy, &rr, &a0, &a1) != 5)
                    { SetResp("ERR|bad arc token: %s", tok); return; }
                    VARIANT vc; VariantInit(&vc);
                    if (!MakeZPtVar(cx, cy, &vc)) { SetResp("ERR|ZMathPoint create failed"); return; }
                    long oid = 0;
                    HRESULT ha = ((PFN_CreateArc)VtSlot(profile, SLOT_PROFILE_CREATEARC))(profile, vc, rr, a0 * DSH_DEG2RAD, a1 * DSH_DEG2RAD, 0, &oid);
                    VariantClear(&vc);
                    if (FAILED(ha)) { SetResp("ERR|CreateArc hr=0x%08X", ha); return; }
                    narc++;
                    px = cx + rr * cos(a1 * DSH_DEG2RAD);
                    py = cy + rr * sin(a1 * DSH_DEG2RAD);
                    havePrev = 1;
                }
                else if (tok[0] == 0x63 && tok[1] == 0x3a)
                {
                    double cx = 0, cy = 0, rr = 0;
                    if (sscanf(tok + 2, "%lf,%lf,%lf", &cx, &cy, &rr) != 3)
                    { SetResp("ERR|bad circle token: %s", tok); return; }
                    VARIANT vc; VariantInit(&vc);
                    if (!MakeZPtVar(cx, cy, &vc)) { SetResp("ERR|ZMathPoint create failed"); return; }
                    long oid = 0;
                    HRESULT hc = ((PFN_CreateCircle)VtSlot(profile, SLOT_PROFILE_CREATECIRCLE))(profile, vc, rr, 0, &oid);
                    VariantClear(&vc);
                    if (FAILED(hc)) { SetResp("ERR|CreateCircle hr=0x%08X", hc); return; }
                    ncirc++;
                }
                else if (tok[0] == 0x6d && tok[1] == 0x3a)
                {
                    double x = 0, y = 0;
                    sscanf(tok + 2, "%lf,%lf", &x, &y);
                    px = x; py = y; havePrev = 1;   // 抬笔：只移动，不连线
                }
                else
                {
                    double x = 0, y = 0;
                    sscanf(tok, "%lf,%lf", &x, &y);
                    if (havePrev)
                    {
                        VARIANT v1, v2; VariantInit(&v1); VariantInit(&v2);
                        if (!MakeZPtVar(px, py, &v1) || !MakeZPtVar(x, y, &v2)) { SetResp("ERR|ZMathPoint create failed"); return; }
                        long oid = 0;
                        HRESULT hl = ((PFN_CreateLine)VtSlot(profile, SLOT_PROFILE_CREATELINE))(profile, v1, v2, 0, &oid);
                        VariantClear(&v1); VariantClear(&v2);
                        if (FAILED(hl)) { SetResp("ERR|CreateLine hr=0x%08X", hl); return; }
                        nseg++;
                    }
                    px = x; py = y; havePrev = 1;
                }
                tok = strtok_r(NULL, ";", &s2);
            }
            DshLog("profile: lines=%ld arcs=%ld", nseg, narc);
        }
        ((PFN_GetCurvesCount)VtSlot(profile, SLOT_PROFILE_CURVECOUNT))(profile, &nc);

        if (height <= 0.0)
        {
            // 草图模式：只建轮廓，不做特征
            if (g_sketchProfile) ((IUnknown*)g_sketchProfile)->Release();
            g_sketchProfile = profile;
            ((IUnknown*)profile)->AddRef();
            SetResp("OK|sketch curves=%ld lines=%ld arcs=%ld circles=%ld", nc, nseg, narc, ncirc);
            return;
        }

        void* part = NULL;
        int reuse = (op != 1 && tgt >= 0 && tgt < g_partCount);
        if (reuse)
        {
            part = g_parts[tgt];
        }
        else
        {
            hr = ((PFN_CreatePart)VtSlot(g_scene, SLOT_SCENE_CREATEPART))(g_scene, &part);
            if (FAILED(hr) || !part) { SetResp("ERR|CreatePart hr=0x%08X", hr); return; }
        }
        void* fm = QI(part, IID_IZPartFeatureMgr);
        if (!fm) { SetResp("ERR|no feature mgr"); return; }

        void* feat = NULL;
        if (isSpin)
            hr = ((PFN_Spin)VtSlot(fm, SLOT_FM_SPIN))(fm, op, VARIANT_FALSE, profile, 2 /*ABSORB*/, height, VARIANT_FALSE, &feat);
        else
            hr = ((PFN_Extrude)VtSlot(fm, SLOT_FM_EXTRUDE))(fm, op, VARIANT_FALSE, height, 0.0, 0.0, profile, 2 /*ABSORB*/, &feat);
        if (FAILED(hr)) { SetResp("ERR|%s hr=0x%08X (curves=%ld)", isSpin ? "CreateSpinFeature" : "CreateExtrudeFeature", hr, nc); return; }
        ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);

        // 删掉轮廓曲线，避免预览里出现杂线
        {
            VARIANT cv; VariantInit(&cv);
            if (SUCCEEDED(((PFN_GetCurveIds)VtSlot(profile, SLOT_PROFILE_CURVEIDS))(profile, &cv)) && (cv.vt & VT_ARRAY) && cv.parray)
            {
                long lo = 0, hi = -1;
                SafeArrayGetLBound(cv.parray, 1, &lo); SafeArrayGetUBound(cv.parray, 1, &hi);
                for (long i = lo; i <= hi; i++)
                {
                    VARIANT e; VariantInit(&e);
                    if (SUCCEEDED(SafeArrayGetElement(cv.parray, &i, &e)))
                    {
                        if (e.vt == VT_I4) ((PFN_DelCurve)VtSlot(profile, SLOT_PROFILE_DELCURVE))(profile, e.lVal);
                        VariantClear(&e);
                    }
                }
            }
            VariantClear(&cv);
        }

        ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);
        if (reuse) { SetResp("OK|%s cut into part=%d curves=%ld h=%g", isSpin ? "spin" : "prism", tgt, nc, height); return; }
        void* p = QI(part, IID_IZPart);
        if (g_partCount < MAX_PARTS) g_parts[g_partCount++] = p ? p : part;
        SetResp("OK|%s part=%d curves=%ld h=%g", isSpin ? "spin" : "prism", g_partCount - 1, nc, height);
        return;
    }

    if (_stricmp(cmd, "display") == 0)
    {
        int smooth = atoi(strtok_r(NULL, "|", &save));
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        void* wm = NULL;
        HRESULT hr = ((PFN_GetObj)VtSlot(g_scene, SLOT_SCENE_WINDOWMGR))(g_scene, &wm);
        if (FAILED(hr) || !wm) { SetResp("ERR|WindowMgr hr=0x%08X", hr); return; }
        void* pane = NULL;
        hr = ((PFN_GetObj)VtSlot(wm, SLOT_WM_ACTIVEPANE))(wm, &pane);
        if (FAILED(hr) || !pane) { SetResp("ERR|ActivePane hr=0x%08X", hr); return; }
        const char* drawTok = strtok_r(NULL, "|", &save);
        int draw = drawTok ? atoi(drawTok) : 0;
        HRESULT h1 = ((PFN_SetLong)VtSlot(pane, SLOT_PANE_EDGEDRAW))(pane, smooth);
        HRESULT h2 = 0;
        if (draw) h2 = ((PFN_SetLong)VtSlot(pane, SLOT_PANE_DRAWSTYLE))(pane, draw);
        SetResp("OK|edges=%d draw=%d h1=0x%08X h2=0x%08X", smooth, draw, (unsigned)h1, (unsigned)h2);
        return;
    }

    if (_stricmp(cmd, "verify") == 0)
    {
        int idx = atoi(strtok_r(NULL, "|", &save));
        double ex = atof(strtok_r(NULL, "|", &save));
        double ey = atof(strtok_r(NULL, "|", &save));
        double ez = atof(strtok_r(NULL, "|", &save));
        if (idx < 0 || idx >= g_partCount) { SetResp("ERR|bad part"); return; }
        char info[160] = {0};
        IUnknown* body = FirstBody(g_parts[idx], info, sizeof(info));
        if (!body) { SetResp("ERR|no body (%s)", info); return; }
        VARIANT box; VariantInit(&box);
        HRESULT hr = ((PFN_GetBBox)VtSlot(body, SLOT_BODY_GETBBOX))(body, &box);
        long lo = 0, hi = -1, n = 0;
        if ((box.vt & VT_ARRAY) && box.parray) { SafeArrayGetLBound(box.parray, 1, &lo); SafeArrayGetUBound(box.parray, 1, &hi); n = hi - lo + 1; }
        double v[6] = {0,0,0,0,0,0};
        VARTYPE et = (VARTYPE)(box.vt & VT_TYPEMASK);
        if (n >= 6)
        {
            if (et == VT_R8) { double* p = NULL; if (SUCCEEDED(SafeArrayAccessData(box.parray, (void**)&p))) { for (int i = 0; i < 6; i++) v[i] = p[i]; SafeArrayUnaccessData(box.parray); } }
            else { for (int i = 0; i < 6; i++) { long li = lo + i; VARIANT e; VariantInit(&e); if (SUCCEEDED(SafeArrayGetElement(box.parray, &li, &e)) && e.vt == VT_R8) v[i] = e.dblVal; VariantClear(&e); } }
        }
        VariantClear(&box);
        double sx = v[3]-v[0], sy = v[4]-v[1], sz = v[5]-v[2];
        double tol = 0.6;
        int okx = fabs(sx-ex) <= tol, oky = fabs(sy-ey) <= tol, okz = fabs(sz-ez) <= tol;
        int pass = okx && oky && okz;
        SetResp("OK|%s size=(%.2f,%.2f,%.2f) expected=(%.2f,%.2f,%.2f) d=(%.2f,%.2f,%.2f)",
            pass ? "PASS" : "FAIL", sx, sy, sz, ex, ey, ez, sx-ex, sy-ey, sz-ez);
        return;
    }

    if (_stricmp(cmd, "measure") == 0)
    {
        int idx = atoi(strtok_r(NULL, "|", &save));
        if (idx < 0 || idx >= g_partCount) { SetResp("ERR|bad part"); return; }
        char info[160] = {0};
        IUnknown* body = FirstBody(g_parts[idx], info, sizeof(info));
        if (!body) { SetResp("ERR|no body (%s)", info); return; }
        VARIANT box; VariantInit(&box);
        HRESULT hr = ((PFN_GetBBox)VtSlot(body, SLOT_BODY_GETBBOX))(body, &box);
        long lo = 0, hi = -1, n = 0;
        if ((box.vt & VT_ARRAY) && box.parray) { SafeArrayGetLBound(box.parray, 1, &lo); SafeArrayGetUBound(box.parray, 1, &hi); n = hi - lo + 1; }
        double v[6] = {0,0,0,0,0,0};
        VARTYPE et = (VARTYPE)(box.vt & VT_TYPEMASK);
        if (n >= 6)
        {
            if (et == VT_R8) { double* p = NULL; if (SUCCEEDED(SafeArrayAccessData(box.parray, (void**)&p))) { for (int i = 0; i < 6; i++) v[i] = p[i]; SafeArrayUnaccessData(box.parray); } }
            else { for (int i = 0; i < 6; i++) { long li = lo + i; VARIANT e; VariantInit(&e); if (SUCCEEDED(SafeArrayGetElement(box.parray, &li, &e)) && e.vt == VT_R8) v[i] = e.dblVal; VariantClear(&e); } }
        }
        SetResp("OK|bbox vt=0x%X n=%ld min=(%g,%g,%g) max=(%g,%g,%g) size=(%g,%g,%g)",
            (unsigned)box.vt, n, v[0], v[1], v[2], v[3], v[4], v[5], v[3]-v[0], v[4]-v[1], v[5]-v[2]);
        VariantClear(&box);
        return;
    }

    if (_stricmp(cmd, "bodies") == 0)
    {
        int idx = atoi(strtok_r(NULL, "|", &save));
        if (idx < 0 || idx >= g_partCount) { SetResp("ERR|bad part"); return; }
        VARIANT out; VariantInit(&out);
        HRESULT hr = ((PFN_GetActiveBodies)VtSlot(g_parts[idx], SLOT_PART_ACTIVEBODIES))(g_parts[idx], VARIANT_TRUE, &out);
        long lo = 0, hi = -1, n = 0;
        if ((out.vt & VT_ARRAY) && out.parray) { SafeArrayGetLBound(out.parray, 1, &lo); SafeArrayGetUBound(out.parray, 1, &hi); n = hi - lo + 1; }
        SetResp("OK|bodies hr=0x%08X vt=0x%X n=%ld", hr, (unsigned)out.vt, n);
        VariantClear(&out);
        return;
    }

    if (_stricmp(cmd, "edges") == 0)
    {
        int idx = atoi(strtok_r(NULL, "|", &save));
        if (idx < 0 || idx >= g_partCount) { SetResp("ERR|bad part"); return; }
        char info[160] = {0};
        DshLog("edges: before GetActiveBodies");
        IUnknown* body = FirstBody(g_parts[idx], info, sizeof(info));
        DshLog("edges: GetActiveBodies %s", info);
        if (!body) { SetResp("ERR|no active body (%s)", info); return; }
        HRESULT hr;
        VARIANT ids; VariantInit(&ids);
        DshLog("edges: before GetEdgeIds");
        hr = ((PFN_GetEdgeIds)VtSlot(body, SLOT_BODY_GETEDGEIDS))(body, &ids);
        DshLog("edges: after GetEdgeIds hr=0x%08X vt=0x%X", hr, (unsigned)ids.vt);
        if (FAILED(hr)) { SetResp("ERR|GetEdgeIds hr=0x%08X", hr); return; }
        long lo = 0, hi = -1;
        long n = 0;
        if ((ids.vt & VT_ARRAY) && ids.parray) { SafeArrayGetLBound(ids.parray, 1, &lo); SafeArrayGetUBound(ids.parray, 1, &hi); n = hi - lo + 1; }
        SetResp("OK|edges=%ld vt=0x%X elem=0x%X", n, (unsigned)ids.vt, (unsigned)(ids.vt & VT_TYPEMASK));
        VariantClear(&ids);
        return;
    }

    if (_stricmp(cmd, "chamfer") == 0 || _stricmp(cmd, "blend") == 0)
    {
        int isBlend = _stricmp(cmd, "blend") == 0;
        int idx = atoi(strtok_r(NULL, "|", &save));
        double a = atof(strtok_r(NULL, "|", &save));
        double b = atof(strtok_r(NULL, "|", &save));
        const char* maxTok = strtok_r(NULL, "|", &save);
        long maxN = maxTok ? atol(maxTok) : 0;
        if (idx < 0 || idx >= g_partCount) { SetResp("ERR|bad part"); return; }
        void* part = g_parts[idx];
        void* fm = QI(part, IID_IZPartFeatureMgr);
        if (!fm) { SetResp("ERR|no feature mgr"); return; }

        DshLog("chamfer: begin idx=%d a=%g b=%g maxN=%ld", idx, a, b, maxN);
        char binfo[160] = {0};
        IUnknown* body = FirstBody(part, binfo, sizeof(binfo));
        DshLog("chamfer: %s", binfo);
        HRESULT hr = 0;
        if (!body) { SetResp("ERR|no active body (%s)", binfo); return; }

        VARIANT ids; VariantInit(&ids);
        hr = ((PFN_GetEdgeIds)VtSlot(body, SLOT_BODY_GETEDGEIDS))(body, &ids);
        DshLog("chamfer: GetEdgeIds hr=0x%08X vt=0x%X", hr, (unsigned)ids.vt);
        if (FAILED(hr) || ids.vt == VT_EMPTY) { SetResp("ERR|GetEdgeIds hr=0x%08X vt=%d", hr, ids.vt); return; }
        char info[128] = {0};
        long n = 0;
        VARIANT edgeArr = ToLongArray(ids, &n, info, sizeof(info), maxN);
        DshLog("  chamfer edges: %s", info);

        DshLog("chamfer: calling kernel n=%ld", n);
        void* feat = NULL;
        if (isBlend) hr = ((PFN_Blend)VtSlot(fm, SLOT_FM_BLEND))(fm, edgeArr, a, &feat);
        else
        {
            hr = ((PFN_Chamfer)VtSlot(fm, SLOT_FM_CHAMFER))(fm, edgeArr, a, b, VARIANT_FALSE, &feat);
            if (hr == 0x80004001L)
            {
                // 换原始 VARIANT 数组再试一次，排除数组类型问题
                DshLog("chamfer: retry with raw VARIANT array");
                void* feat2 = NULL;
                HRESULT hr2 = ((PFN_Chamfer)VtSlot(fm, SLOT_FM_CHAMFER))(fm, ids, a, b, VARIANT_FALSE, &feat2);
                DshLog("chamfer: raw retry hr=0x%08X", hr2);
                if (SUCCEEDED(hr2)) hr = hr2;
            }
        }
        VariantClear(&ids);
        VariantClear(&edgeArr);
        if (SUCCEEDED(hr)) ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);
        if (FAILED(hr)) SetResp("ERR|%s hr=0x%08X", isBlend ? "blend" : "chamfer", hr);
        else SetResp("OK|%s edges=%ld", isBlend ? "blend" : "chamfer", n);
        return;
    }

    if (_stricmp(cmd, "fit") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        void* wm = NULL;
        if (FAILED(((PFN_GetObj)VtSlot(g_scene, SLOT_SCENE_WINDOWMGR))(g_scene, &wm)) || !wm) { SetResp("ERR|no windowmgr"); return; }
        void* pane = NULL;
        if (FAILED(((PFN_GetObj)VtSlot(wm, SLOT_WM_ACTIVEPANE))(wm, &pane)) || !pane) { SetResp("ERR|no pane"); return; }
        HRESULT hr = ((PFN_Fit)VtSlot(pane, SLOT_PANE_FITGEOM))(pane);
        SetResp(FAILED(hr) ? "ERR|FitGeometry hr=0x%08X" : "OK|fit", hr);
        return;
    }

    if (_stricmp(cmd, "cam") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        void* wm = NULL;
        if (FAILED(((PFN_GetObj)VtSlot(g_scene, SLOT_SCENE_WINDOWMGR))(g_scene, &wm)) || !wm) { SetResp("ERR|no windowmgr"); return; }
        void* pane = NULL;
        if (FAILED(((PFN_GetObj)VtSlot(wm, SLOT_WM_ACTIVEPANE))(wm, &pane)) || !pane) { SetResp("ERR|no pane"); return; }
        long L=0,T=0,R=0,B=0;
        ((PFN_GetRect)VtSlot(pane, SLOT_PANE_GETRECT))(pane, &L, &T, &R, &B);
        void* cam = NULL;
        if (FAILED(((PFN_GetObj)VtSlot(pane, SLOT_PANE_CAMERA))(pane, &cam)) || !cam) { SetResp("ERR|no camera"); return; }
        VARIANT vp, vd, vu; VariantInit(&vp); VariantInit(&vd); VariantInit(&vu);
        ((PFN_GetVar)VtSlot(cam, SLOT_CAM_POSITION))(cam, &vp);
        ((PFN_GetVar)VtSlot(cam, SLOT_CAM_DIRECTION))(cam, &vd);
        ((PFN_GetVar)VtSlot(cam, SLOT_CAM_UP))(cam, &vu);
        VARIANT_BOOL persp = VARIANT_FALSE; double fov = 0;
        ((PFN_GetBool)VtSlot(cam, SLOT_CAM_PERSPECTIVE))(cam, &persp);
        ((PFN_GetDbl)VtSlot(cam, SLOT_CAM_FOV))(cam, &fov);
        double P[3],D[3],U[3];
        VariantTo3(vp,P); VariantTo3(vd,D); VariantTo3(vu,U);
        SetResp("OK|pane=%ld,%ld,%ld,%ld;persp=%d;fov=%g;pos=%g,%g,%g;dir=%g,%g,%g;up=%g,%g,%g",
            L,T,R,B, persp?1:0, fov, P[0],P[1],P[2], D[0],D[1],D[2], U[0],U[1],U[2]);
        VariantClear(&vp); VariantClear(&vd); VariantClear(&vu);
        return;
    }

    if (_stricmp(cmd, "open") == 0)
    {
        if (!g_app) { SetResp("ERR|no app"); return; }
        const char* path = strtok_r(NULL, "|", &save);
        BSTR b = MakeBstr(path);
        VARIANT_BOOL already = VARIANT_FALSE;
        void* doc = NULL;
        HRESULT hr = ((PFN_OpenFile2)VtSlot(g_app, SLOT_APP_OPENFILE2))(g_app, b, VARIANT_FALSE, VARIANT_TRUE, &already, &doc);
        SysFreeString(b);
        if (FAILED(hr) || !doc) { SetResp("ERR|OpenFile2 hr=0x%08X", hr); return; }
        SetResp("OK|opened alreadyOpen=%d", already ? 1 : 0);
        return;
    }

    if (_stricmp(cmd, "bool") == 0)
    {
        int ti = atoi(strtok_r(NULL, "|", &save));
        int oi = atoi(strtok_r(NULL, "|", &save));
        int op = atoi(strtok_r(NULL, "|", &save));
        if (ti < 0 || ti >= g_partCount || oi < 0 || oi >= g_partCount)
        {
            SetResp("ERR|bad part index");
            return;
        }
        void* feat = NULL;
        HRESULT hr = ((PFN_Boolean)VtSlot(g_parts[ti], SLOT_PART_BOOLEAN))(g_parts[ti], g_parts[oi], op, &feat);
        if (SUCCEEDED(hr)) ((PFN_PartUpdate)VtSlot(g_parts[ti], SLOT_PART_UPDATE))(g_parts[ti]);
        SetResp(FAILED(hr) ? "ERR|Boolean hr=0x%08X" : "OK|boolean", hr);
        return;
    }

    if (_stricmp(cmd, "holes") == 0)
    {
        // holes|targetIdx|count|bcdRadius|holeRadius|z0|height
        int ti = atoi(strtok_r(NULL, "|", &save));
        int count = atoi(strtok_r(NULL, "|", &save));
        double bcd = atof(strtok_r(NULL, "|", &save));
        double hr0 = atof(strtok_r(NULL, "|", &save));
        double z0 = atof(strtok_r(NULL, "|", &save));
        double hh = atof(strtok_r(NULL, "|", &save));
        const char* axTok = strtok_r(NULL, "|", &save);
        int axis = axTok ? atoi(axTok) : 0;   // 0=Z, 1=Y
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        if (ti < 0 || ti >= g_partCount) { SetResp("ERR|bad target"); return; }
        if (count < 1 || count > 64) { SetResp("ERR|bad count"); return; }

        void* target = g_parts[ti];
        int done = 0;
        for (int i = 0; i < count; i++)
        {
            double a = (2.0 * 3.14159265358979 * i) / count;
            double c = bcd * cos(a), s2 = bcd * sin(a);
            VARIANT pt, vec;
            if (axis == 1)      { pt = MakePoint(c, z0, s2); vec = MakePoint(0, 1, 0); }
            else if (axis == 2) { pt = MakePoint(z0, 0, bcd); vec = MakePoint(1, 0, 0); }  // X 向孔，bcd = 高度 z
            else                { pt = MakePoint(c, s2, z0); vec = MakePoint(0, 0, 1); }
            void* part = NULL;
            HRESULT hr = ((PFN_CreatePart)VtSlot(g_scene, SLOT_SCENE_CREATEPART))(g_scene, &part);
            if (FAILED(hr) || !part) { VariantClear(&pt); VariantClear(&vec); SetResp("ERR|CreatePart hr=0x%08X", hr); return; }
            void* fm = QI(part, IID_IZPartFeatureMgr);
            if (!fm) { VariantClear(&pt); VariantClear(&vec); SetResp("ERR|no feature mgr"); return; }
            void* feat = NULL;
            hr = ((PFN_FMCyl)VtSlot(fm, SLOT_FM_CREATECYL))(fm, hr0, hh, pt, vec, &feat);
            VariantClear(&pt); VariantClear(&vec);
            if (FAILED(hr)) { SetResp("ERR|tool cylinder %d hr=0x%08X", i, hr); return; }
            ((PFN_PartUpdate)VtSlot(part, SLOT_PART_UPDATE))(part);

            void* bf = NULL;
            hr = ((PFN_Boolean)VtSlot(target, SLOT_PART_BOOLEAN))(target, part, 2 /*Z_SUBTRACT*/, &bf);
            if (FAILED(hr)) { SetResp("ERR|subtract %d hr=0x%08X", i, hr); return; }
            done++;
        }
        ((PFN_PartUpdate)VtSlot(target, SLOT_PART_UPDATE))(target);
        SetResp("OK|holes=%d", done);
        return;
    }

    if (_stricmp(cmd, "save") == 0)
    {
        if (!g_scene) { SetResp("ERR|no scene"); return; }
        const char* path = strtok_r(NULL, "|", &save);
        BSTR b = MakeBstr(path);
        HRESULT hr = ((PFN_SaveAs)VtSlot(g_scene, SLOT_SCENE_SAVEAS))(g_scene, b, Z_LINKS_SAVE_ALL, VARIANT_TRUE);
        SysFreeString(b);
        SetResp(FAILED(hr) ? "ERR|SaveAs hr=0x%08X" : "OK|saved", hr);
        return;
    }

    SetResp("ERR|unknown command %s", cmd);
}

// ---------------------------------------------------------------- window -----
// 关键：命令必须跑在 CAXA 的“主 UI 线程”上。插件初始化线程往往不是 UI 线程，
// 若在插件线程取文档对象，COM 会跨套间编组并死锁（GetActiveDoc/GetOpenDocs 卡住）。
// 做法：子类化主窗口，把 WM_APP_CMD 投给它 —— 于是 ExecCommand 在 UI 线程执行。
static HWND    g_mainWnd = NULL;
static WNDPROC g_oldProc = NULL;
static DWORD   g_uiThread = 0;

static LRESULT CALLBACK MainSubclassProc(HWND h, UINT msg, WPARAM wp, LPARAM lp)
{
    if (msg == WM_APP_CMD)
    {
        char local[sizeof(g_cmd)];
        EnterCriticalSection(&g_lock);
        memcpy(local, g_cmd, sizeof(local));
        LeaveCriticalSection(&g_lock);

        ExecCommand(local);
        SetEvent(g_evt);
        return 0;
    }
    return CallWindowProcW(g_oldProc, h, msg, wp, lp);
}

static BOOL CALLBACK FindMainWndProc(HWND h, LPARAM lp)
{
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    if (pid != GetCurrentProcessId()) return TRUE;
    if (!IsWindowVisible(h)) return TRUE;

    wchar_t title[256] = {0};
    GetWindowTextW(h, title, 255);
    if (!title[0]) return TRUE;

    RECT r; GetWindowRect(h, &r);
    long area = (r.right - r.left) * (r.bottom - r.top);
    long* best = (long*)lp;
    if (area > *best)
    {
        *best = area;
        g_mainWnd = h;
    }
    return TRUE;
}

// 延迟绑定：主窗口可能在插件初始化之后才创建
static void EnsureMainWindow()
{
    if (g_mainWnd && IsWindow(g_mainWnd)) return;
    long best = 0;
    g_mainWnd = NULL;
    EnumWindows(FindMainWndProc, (LPARAM)&best);
    if (g_mainWnd)
    {
        g_uiThread = GetWindowThreadProcessId(g_mainWnd, NULL);
        g_oldProc = (WNDPROC)SetWindowLongPtrW(g_mainWnd, GWLP_WNDPROC, (LONG_PTR)MainSubclassProc);
        DshLog("late main window=%p ui thread=%lu old=%p", g_mainWnd, g_uiThread, (void*)g_oldProc);
    }
}

static LRESULT CALLBACK WndProc(HWND h, UINT msg, WPARAM wp, LPARAM lp)
{
    if (msg == WM_APP_CMD)
    {
        char local[sizeof(g_cmd)];
        EnterCriticalSection(&g_lock);
        memcpy(local, g_cmd, sizeof(local));
        LeaveCriticalSection(&g_lock);

        ExecCommand(local);
        SetEvent(g_evt);
        return 0;
    }
    return DefWindowProc(h, msg, wp, lp);
}

// ------------------------------------------------------------ hardening -----
enum { RISK_EDGES = 0, RISK_CHAMFER = 1, RISK_BLEND = 2 };

static int RiskBit(const char* cmd)
{
    if (_stricmp(cmd, "chamfer") == 0) return -1;  // E_NOTIMPL，安全
    if (_stricmp(cmd, "blend") == 0) return RISK_BLEND;
    return -1;
}

static int IsDisabled(const char* cmd)
{
    int b = RiskBit(cmd);
    return b >= 0 && (g_disabledMask & (1 << b)) != 0;
}

static void DisableClass(int b)
{
    if (b < 0) return;
    { LONG _o; do { _o = g_disabledMask; } while (InterlockedCompareExchange(&g_disabledMask, _o | (1L << b), _o) != _o); }
    DshLog("breaker: class %d disabled", b);
}

static DWORD TimeoutFor(const char* cmd)
{
    if (RiskBit(cmd) >= 0) return 12000;                 // 高风险接口：短超时
    if (_stricmp(cmd, "save") == 0 || _stricmp(cmd, "image") == 0) return 60000;
    if (_stricmp(cmd, "new_scene") == 0) return 30000;
    return 30000;
}

// ------------------------------------------------------------ pipe server ----
static DWORD WINAPI PipeThread(LPVOID)
{
    DshLog("pipe: thread started");
    for (;;)
    {
        HANDLE pipe = CreateNamedPipeW(g_pipeName,
            PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            1, 8192, 8192, 0, NULL);
        if (pipe == INVALID_HANDLE_VALUE) { DshLog("pipe: create failed %lu", GetLastError()); Sleep(1000); continue; }

        BOOL ok = ConnectNamedPipe(pipe, NULL) ? TRUE : (GetLastError() == ERROR_PIPE_CONNECTED);
        if (!ok) { CloseHandle(pipe); continue; }
        DshLog("pipe: client connected");

        char line[8192];
        for (;;)
        {
            // ---- 带空闲超时的行读取（避免被"连上不说话"的客户端堵死）----
            DWORD total = 0;
            int closed = 0, gotLine = 0;
            DWORD start = GetTickCount();
            for (;;)
            {
                DWORD avail = 0;
                if (!PeekNamedPipe(pipe, NULL, 0, NULL, &avail, NULL)) { closed = 1; break; }
                if (avail == 0)
                {
                    if (GetTickCount() - start > 180000) { closed = 1; break; }
                    Sleep(15);
                    continue;
                }
                char buf[512];
                DWORD want = avail < (DWORD)sizeof(buf) ? avail : (DWORD)sizeof(buf);
                DWORD got = 0;
                if (!ReadFile(pipe, buf, want, &got, NULL) || got == 0) { closed = 1; break; }
                for (DWORD i = 0; i < got; i++)
                {
                    if (buf[i] == '\n') { gotLine = 1; break; }
                    if (buf[i] != '\r' && total < sizeof(line) - 1) line[total++] = buf[i];
                }
                if (gotLine) break;
            }
            if (closed || !gotLine || total == 0) break;
            line[total] = 0;

            // 命令名（第一个 | 之前）
            char name[64] = { 0 };
            { const char* s = line; int i = 0; while (*s && *s != '|' && i < 63) name[i++] = *s++; }

            char out[8192];
            if (InterlockedCompareExchange(&g_wedged, 1, 1) == 1)
            {
                _snprintf(out, sizeof(out) - 1, "ERR|bridge wedged (a previous call never returned; restart CAXA)");
            }
            else if (IsDisabled(name))
            {
                _snprintf(out, sizeof(out) - 1, "ERR|%s disabled by circuit breaker (restart CAXA to reset)", name);
            }
            else
            {
                EnterCriticalSection(&g_lock);
                strncpy(g_cmd, line, sizeof(g_cmd) - 1);
                g_cmd[sizeof(g_cmd) - 1] = 0;
                g_resp[0] = 0;
                ResetEvent(g_evt);
                LeaveCriticalSection(&g_lock);

                EnsureMainWindow();
                if (!PostMessage(g_mainWnd ? g_mainWnd : g_hwnd, WM_APP_CMD, 0, 0))
                    DshLog("pipe: PostMessage failed %lu", GetLastError());

                DWORD timeout = TimeoutFor(name);
                DWORD w = WaitForSingleObject(g_evt, timeout);
                if (w == WAIT_OBJECT_0)
                {
                    EnterCriticalSection(&g_lock);
                    strncpy(out, g_resp, sizeof(out) - 1);
                    LeaveCriticalSection(&g_lock);
                }
                else
                {
                    InterlockedExchange(&g_wedged, 1);
                    DisableClass(RiskBit(name));
                    DshLog("watchdog: %s timed out after %lu ms", name, timeout);
                    _snprintf(out, sizeof(out) - 1,
                        "ERR|%s timed out after %lu ms - CAXA main thread is stuck, restart CAXA", name, timeout);
                }
            }
            out[sizeof(out) - 1] = 0;
            strcat(out, "\r\n");
            DWORD written = 0;
            WriteFile(pipe, out, (DWORD)strlen(out), &written, NULL);
        }

        FlushFileBuffers(pipe);
        DisconnectNamedPipe(pipe);
        CloseHandle(pipe);
        DshLog("pipe: client disconnected");
    }
    return 0;
}

// ---------------------------------------------------------------- init -------
bool BridgeInit(void* site)
{
    DshLog("BridgeInit site=%p", site);
    if (!site) return false;

    wcscpy(g_pipeName, L"\\\\.\\pipe\\caxa-dsh-bridge");
    {
        char tmp[MAX_PATH] = {0}, file[MAX_PATH + 32];
        GetTempPathA(MAX_PATH, tmp);
        _snprintf(file, sizeof(file) - 1, "%scaxa-dsh-bridge.txt", tmp);
        FILE* f = fopen(file, "w");
        if (f) { fprintf(f, "%ls", g_pipeName); fclose(f); }
        DshLog("pipe name: %ls", g_pipeName);
    }
    InitializeCriticalSection(&g_lock);
    g_evt = CreateEventW(NULL, TRUE, FALSE, NULL);

    // IZAddinSite is dual: slot 7 = get_Application (no type library needed)
    void** vtbl = *(void***)site;
    DshLog("site vtable=%p slot7=%p", (void*)vtbl, vtbl[SLOT_SITE_GETAPP]);

    void* appRaw = NULL;
    HRESULT hr = ((PFN_SiteGetApp)vtbl[SLOT_SITE_GETAPP])(site, &appRaw);
    DshLog("site.get_Application hr=0x%08X app=%p", hr, appRaw);
    if (FAILED(hr) || !appRaw) return false;

    g_app = QI(appRaw, IID_IZBaseApp);
    if (!g_app) g_app = appRaw;
    DshLog("app=%p", g_app);

    WNDCLASSEXW wc = { 0 };
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = WndProc;
    wc.hInstance = GetModuleHandleW(NULL);
    wc.lpszClassName = WNDCLASS_NAME;
    RegisterClassExW(&wc);

    g_hwnd = CreateWindowExW(0, WNDCLASS_NAME, L"dsh", 0, 0, 0, 0, 0,
                             HWND_MESSAGE, NULL, wc.hInstance, NULL);
    DshLog("hidden window=%p", g_hwnd);
    if (!g_hwnd) return false;

    // 找主窗口并子类化——让命令跑在 UI 线程
    {
        long best = 0;
        EnumWindows(FindMainWndProc, (LPARAM)&best);
        DshLog("main window=%p (init thread=%lu)", g_mainWnd, GetCurrentThreadId());
        if (g_mainWnd)
        {
            g_uiThread = GetWindowThreadProcessId(g_mainWnd, NULL);
            DshLog("ui thread=%lu", g_uiThread);
            g_oldProc = (WNDPROC)SetWindowLongPtrW(g_mainWnd, GWLP_WNDPROC, (LONG_PTR)MainSubclassProc);
            DshLog("subclass old proc=%p", (void*)g_oldProc);
        }
    }

    HANDLE th = CreateThread(NULL, 0, PipeThread, NULL, 0, NULL);
    if (th) CloseHandle(th);

    DshLog("BridgeInit done");
    return true;
}

// ------------------------------------------------------- standalone host -----
// 独立进程模式：不依赖 CAXA 插件，通过 COM(ROT) 拿到运行中的实例。
extern "C" __declspec(dllexport) int DshAttach(void* unknown)
{
    if (!unknown) return 0;
    void* app = QI(unknown, IID_IZBaseApp);
    if (!app) return 0;
    g_app = app;

    VARIANT v; VariantInit(&v);
    HRESULT hr = ((PFN_GetActiveDoc)VtSlot(g_app, SLOT_APP_GETACTIVEDOC))(g_app, &v);
    if (FAILED(hr)) { DshLog("ActiveDoc hr=0x%08X", hr); return 0; }

    void* doc = NULL;
    if (v.vt == VT_DISPATCH && v.pdispVal) doc = v.pdispVal;
    else if (v.vt == VT_UNKNOWN && v.punkVal) doc = v.punkVal;

    int ok = 0;
    if (doc) {
        g_doc = doc;
        g_scene = QI(doc, IID_IZSceneDoc);
        g_partCount = 0;
        ok = g_scene ? 1 : 0;
    }
    VariantClear(&v);
    DshLog("standalone attach ok=%d scene=%p", ok, g_scene);
    return ok;
}

extern "C" __declspec(dllexport) void DshExec(char* line)
{
    ExecCommand(line);
}

extern "C" __declspec(dllexport) const char* DshResp(void)
{
    return g_resp;
}
