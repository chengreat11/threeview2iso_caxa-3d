// CaxaComHost.cs — 独立的 CAXA 3D 2024 COM 自动化宿主。
//
// 为什么要这个 C# 宿主：
//   CAXA 3D 的 ICAPI 类型库虽然已在 HKLM 注册（1a.0 = 26.0），但 PowerShell/脚本
//   以纯 IDispatch 访问 ZIronCADApp 仍会报 TYPE_E_LIBNOTREGISTERED。
//   用 CAXA 自带的 interop.ICApiIronCAD.dll 在编译期绑定接口（强类型 RCW），
//   再通过 COM 跨进程调用，实测完全可用，且不需要修改 CAXA 安装目录。
//
// 协议：stdin/stdout 按行 JSON
//   请求  {"id":"1","cmd":"block","args":{...}}
//   响应  {"id":"1","ok":true,"result":{...}} 或 {"id":"1","ok":false,"error":"..."}
// 所有命令都在同一个 STA 线程里执行（COM 对象不需要跨套间）。

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using interop.ICApiIronCAD;

namespace CaxaComHost
{
    internal static class Program
    {
        private static object appObj;
        private static Type appType;
        private static IZBaseApp baseApp;
        private static IZDoc doc;
        private static IZSceneDoc scene;
        private static bool startedByHost;
        private static bool booted;
        private static Process launchedProcess;
        private static readonly Dictionary<string, IZPart> parts = new Dictionary<string, IZPart>();
        private static int nextPartId = 1;

        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                Console.OutputEncoding = new UTF8Encoding(false);
                Console.InputEncoding = new UTF8Encoding(false);
            }
            catch { }
            JavaScriptSerializer ser = new JavaScriptSerializer();
            ser.MaxJsonLength = int.MaxValue;
            ser.RecursionLimit = 200;

            string line;
            while ((line = Console.ReadLine()) != null)
            {
                if (line.Trim().Length == 0) continue;
                string id = "";
                try
                {
                    Dictionary<string, object> req = ser.DeserializeObject(line) as Dictionary<string, object>;
                    if (req == null) throw new Exception("请求不是 JSON 对象");
                    if (req.ContainsKey("id")) id = Convert.ToString(req["id"]);
                    string cmd = req.ContainsKey("cmd") ? Convert.ToString(req["cmd"]) : "";
                    Dictionary<string, object> a = req.ContainsKey("args")
                        ? (req["args"] as Dictionary<string, object> ?? new Dictionary<string, object>())
                        : new Dictionary<string, object>();
                    object result = Dispatch(cmd, a);
                    WriteResponse(ser, id, true, result, null);
                }
                catch (Exception ex)
                {
                    Exception root = ex;
                    while (root.InnerException != null) root = root.InnerException;
                    WriteResponse(ser, id, false, null, ex.Message + (root != ex ? " | inner: " + root.Message : ""));
                    if (Environment.GetEnvironmentVariable("CAXA_COM_DEBUG") == "1")
                    {
                        Console.Error.WriteLine(ex.ToString());
                        Console.Error.Flush();
                    }
                }
            }
            QuitAppIfOurs();
            return 0;
        }

        private static void WriteResponse(JavaScriptSerializer ser, string id, bool ok, object result, string error)
        {
            Dictionary<string, object> resp = new Dictionary<string, object>();
            resp["id"] = id;
            resp["ok"] = ok;
            if (ok) resp["result"] = result;
            else resp["error"] = error;
            Console.WriteLine(ser.Serialize(resp));
            Console.Out.Flush();
        }

        // ------------------------------------------------------------ dispatch --
        private static object Dispatch(string cmd, Dictionary<string, object> a)
        {
            string c = (cmd ?? "").ToLowerInvariant();
            switch (c)
            {
                case "connect": return CmdConnect();
                case "status": return CmdStatus();
                case "newscene": return CmdNewScene(a);
                case "block": return CmdBlock(a);
                case "cylinder": return CmdCylinder(a);
                case "sphere": return CmdSphere(a);
                case "prism": return CmdPrism(a);
                case "spin": return CmdSpin(a);
                case "boolean": return CmdBoolean(a);
                case "measure": return CmdMeasure(a);
                case "save": return CmdSave(a);
                case "capture": return CmdCapture(a);
                case "shutdown": return CmdShutdown(a);
                default: throw new Exception("未知命令: " + cmd);
            }
        }

        private static void Boot()
        {
            if (booted) return;
            Process[] existing = Process.GetProcessesByName("IRONCAD");
            bool noneRunning = existing.Length == 0;
            foreach (Process p in existing) { try { p.Dispose(); } catch { } }
            startedByHost = noneRunning;

            // DSH/命令行环境下直接从 COM 激活时，DCOM 用错误的“当前目录”拉起 CAXA 可能失败
            // （80080005）。教训来自 caxa-dsh：CAXA 必须以 bin 为工作目录启动。
            // 因此没有运行中的实例时，先自己用 bin 作为工作目录启动 /Automation 实例，再附着。
            if (noneRunning)
            {
                string binDir = Environment.GetEnvironmentVariable("CAXA_BIN");
                if (string.IsNullOrEmpty(binDir)) binDir = @"D:\Program Files\CAXA\CAXA 3D\2024\bin";
                string exe = Path.Combine(binDir, "IRONCAD.exe");
                if (!File.Exists(exe))
                    throw new Exception("找不到 CAXA 3D： " + exe + "（可用环境变量 CAXA_BIN 覆盖）");
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = exe;
                psi.Arguments = "/Automation";
                psi.WorkingDirectory = binDir;
                psi.UseShellExecute = false;
                // 防止 CAXA 的 stdout/stderr 混入本宿主的 JSON-lines 协议流
                psi.RedirectStandardInput = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                launchedProcess = Process.Start(psi);
                if (launchedProcess == null) throw new Exception("启动 CAXA 3D 失败");
                launchedProcess.OutputDataReceived += (s, e) => { };
                launchedProcess.ErrorDataReceived += (s, e) => { };
                launchedProcess.BeginOutputReadLine();
                launchedProcess.BeginErrorReadLine();
                try { launchedProcess.StandardInput.Close(); } catch { }
                // CAXA /Automation 初始化约需 8~10 秒
                DateTime startedAt = DateTime.Now;
                DateTime deadline = startedAt.AddSeconds(35);
                while (DateTime.Now < deadline)
                {
                    Thread.Sleep(500);
                    if (launchedProcess.HasExited)
                        throw new Exception("CAXA 3D 启动后立即退出（exit=" + launchedProcess.ExitCode + "）");
                    if ((DateTime.Now - startedAt).TotalMilliseconds >= 10000) break;
                }
            }

            string[] progIds = new string[] { "IRONCAD.Application.26.0", "IronCAD.Application.26.0", "IRONCAD.Application" };
            Exception last = null;
            foreach (string pid in progIds)
            {
                Type t = Type.GetTypeFromProgID(pid);
                if (t == null) continue;
                try
                {
                    object o = Activator.CreateInstance(t);
                    object z = t.InvokeMember("ZIronCADApp", BindingFlags.GetProperty, null, o, null);
                    IZBaseApp b = (IZBaseApp)z;
                    appObj = o;
                    appType = t;
                    baseApp = b;
                    booted = true;
                    return;
                }
                catch (Exception e) { last = e; }
            }
            if (startedByHost && launchedProcess != null)
            {
                try { if (!launchedProcess.HasExited) launchedProcess.Kill(); } catch { }
            }
            throw new Exception("无法连接 CAXA 3D COM（IRONCAD.Application.26.0）：" +
                (last == null ? "ProgID 未注册" : last.Message) +
                (noneRunning ? "" : "；检测到已有 CAXA 进程，请先关闭它再重试（非 /Automation 实例可能拒绝跨进程 COM）"));
        }

        private static void RequireScene()
        {
            if (scene == null) throw new Exception("还没有场景，请先 newScene");
        }

        private static object CmdConnect()
        {
            Boot();
            return CmdStatus();
        }

        private static object CmdStatus()
        {
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["booted"] = booted;
            r["startedByHost"] = startedByHost;
            if (booted)
            {
                r["version"] = "26.0";
                r["docs"] = GetDocsCount();
                try { r["processId"] = baseApp.GetProcessID(); } catch { r["processId"] = 0; }
            }
            r["hasScene"] = scene != null;
            r["parts"] = parts.Count;
            return r;
        }

        private static int GetDocsCount()
        {
            try { return baseApp.GetOpenDocsCount(); } catch { return -1; }
        }

        private static object CmdNewScene(Dictionary<string, object> a)
        {
            Boot();
            bool visible = GetBool(a, "visible", true);
            doc = baseApp.CreateNewDoc(eZDocType.Z_SCENE, false, true, "", visible);
            if (doc == null) throw new Exception("CreateNewDoc 返回空文档");
            scene = doc as IZSceneDoc;
            if (scene == null) throw new Exception("新文档不是场景文档（IZSceneDoc）");
            parts.Clear();
            nextPartId = 1;
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["created"] = true;
            r["visible"] = visible;
            r["docs"] = GetDocsCount();
            return r;
        }

        private static string StorePart(IZPart part)
        {
            string id = "p" + (nextPartId++);
            parts[id] = part;
            return id;
        }

        private static IZPart GetPart(Dictionary<string, object> a, string key)
        {
            string id = GetString(a, key);
            if (!parts.ContainsKey(id)) throw new Exception("找不到零件 " + key + "=" + id);
            return parts[id];
        }

        private static IZPart NewPart()
        {
            RequireScene();
            IZPart part = scene.CreatePart();
            if (part == null) throw new Exception("CreatePart 返回空");
            return part;
        }

        private static IZPart MakeBlockPart(double x1, double y1, double z1, double x2, double y2, double z2)
        {
            if (x2 < x1) { double t = x1; x1 = x2; x2 = t; }
            if (y2 < y1) { double t = y1; y1 = y2; y2 = t; }
            if (z2 < z1) { double t = z1; z1 = z2; z2 = t; }
            double z0 = z1, zTop = z2;
            IZPart part = NewPart();
            IZPartFeatureMgr fm = (IZPartFeatureMgr)part;
            // 始终从 z=0 建到 zTop；规避 IZPartFeatureMgr.CreateBlock 可能忽略 p1.z 的问题
            fm.CreateBlock(new double[] { x1, y1, 0 }, new double[] { x2, y2, zTop });
            part.Update();
            if (z0 > 1e-9)
            {
                IZPart tool = NewPart();
                IZPartFeatureMgr tfm = (IZPartFeatureMgr)tool;
                tfm.CreateBlock(new double[] { x1, y1, 0 }, new double[] { x2, y2, z0 });
                tool.Update();
                part.Boolean(tool, eZOperationType.Z_SUBTRACT);
                part.Update();
            }
            return part;
        }

        private static object CmdBlock(Dictionary<string, object> a)
        {
            RequireScene();
            double x1, y1, z1, x2, y2, z2;
            if (a.ContainsKey("p1") && a.ContainsKey("p2"))
            {
                double[] p1 = ToDoubles(a["p1"], 3);
                double[] p2 = ToDoubles(a["p2"], 3);
                x1 = p1[0]; y1 = p1[1]; z1 = p1[2];
                x2 = p2[0]; y2 = p2[1]; z2 = p2[2];
            }
            else
            {
                x1 = GetDouble(a, "x1"); y1 = GetDouble(a, "y1"); z1 = GetDouble(a, "z1");
                x2 = GetDouble(a, "x2"); y2 = GetDouble(a, "y2"); z2 = GetDouble(a, "z2");
            }
            IZPart part = MakeBlockPart(x1, y1, z1, x2, y2, z2);
            return PartResult(StorePart(part));
        }

        private static IZPart MakeCylinderPart(double r, double h, double[] pt, double[] vec)
        {
            IZPart part = NewPart();
            IZPartFeatureMgr fm = (IZPartFeatureMgr)part;
            fm.CreateCylinder(r, h, pt, vec);
            part.Update();
            return part;
        }

        private static object CmdCylinder(Dictionary<string, object> a)
        {
            RequireScene();
            double r = GetDouble(a, "r");
            double h = GetDouble(a, "h");
            double[] pt = ToDoubles(a["pt"], 3);
            double[] vec = ToDoubles(a["vec"], 3);
            IZPart part = MakeCylinderPart(r, h, pt, vec);
            return PartResult(StorePart(part));
        }

        private static object CmdSphere(Dictionary<string, object> a)
        {
            RequireScene();
            double r = GetDouble(a, "r");
            double[] c = ToDoubles(a["c"], 3);
            IZPart part = NewPart();
            IZPartFeatureMgr fm = (IZPartFeatureMgr)part;
            fm.CreateSphere(r, c);
            part.Update();
            return PartResult(StorePart(part));
        }

        private static List<double[]> GetLoops(Dictionary<string, object> a)
        {
            List<double[]> flat = new List<double[]>();
            object src = a.ContainsKey("loops") ? a["loops"] : (a.ContainsKey("points") ? a["points"] : null);
            if (src == null) throw new Exception("prism 需要 points 或 loops");
            object[] arr = src as object[];
            if (arr == null) throw new Exception("points/loops 必须是数组");
            // points: [[x,y],...]；loops: [[[x,y],...], ...]
            bool nested = arr.Length > 0 && arr[0] is object[];
            if (nested && arr.Length > 0)
            {
                object first0 = ((object[])arr[0])[0];
                if (!(first0 is object[]))
                {
                    // points: 单环
                    return new List<double[]> { ConvertPoints(arr) };
                }
            }
            foreach (object loopObj in arr)
            {
                object[] loop = loopObj as object[];
                if (loop == null) throw new Exception("loops 的元素必须是点数组");
                flat.Add(ConvertPoints(loop));
            }
            return flat;
        }

        private static double[] ConvertPoints(object[] loop)
        {
            // 每个点可以是 [x,y] 或 {x,y}
            double[] pts = new double[loop.Length * 2];
            for (int i = 0; i < loop.Length; i++)
            {
                object p = loop[i];
                double x, y;
                if (p is object[])
                {
                    object[] xy = (object[])p;
                    if (xy.Length < 2) throw new Exception("点至少需要两个坐标");
                    x = Convert.ToDouble(xy[0]);
                    y = Convert.ToDouble(xy[1]);
                }
                else if (p is Dictionary<string, object>)
                {
                    Dictionary<string, object> d = (Dictionary<string, object>)p;
                    x = GetDouble(d, "x");
                    y = GetDouble(d, "y");
                }
                else throw new Exception("无法解析点坐标");
                pts[i * 2] = x;
                pts[i * 2 + 1] = y;
            }
            return pts;
        }

        private static void AddLoopToProfile(IZProfile profile, double[] pts)
        {
            int n = pts.Length / 2;
            if (n < 3) throw new Exception("闭合轮廓至少需要 3 个点");
            // 去掉与首点重复的末点
            if (Math.Abs(pts[0] - pts[(n - 1) * 2]) < 1e-12 &&
                Math.Abs(pts[1] - pts[(n - 1) * 2 + 1]) < 1e-12) n--;
            if (n < 3) throw new Exception("闭合轮廓至少需要 3 个不重复的点");
            for (int i = 0; i < n; i++)
            {
                int j = (i + 1) % n;
                double[] p1 = new double[] { pts[i * 2], pts[i * 2 + 1] };
                double[] p2 = new double[] { pts[j * 2], pts[j * 2 + 1] };
                double dx = p2[0] - p1[0], dy = p2[1] - p1[1];
                if (dx * dx + dy * dy < 1e-18) continue;
                profile.CreateLine(p1, p2, 0);
            }
        }

        private static void DeleteProfileCurves(IZProfile profile)
        {
            try
            {
                object idsObj = profile.GetCurveIds();
                IEnumerable en = idsObj as IEnumerable;
                if (en == null) return;
                List<int> ids = new List<int>();
                foreach (object o in en) ids.Add(Convert.ToInt32(o));
                foreach (int id in ids) profile.DeleteCurve(id);
            }
            catch { /* 吸收；曲线删除失败不影响建模 */ }
        }

        private static object CmdPrism(Dictionary<string, object> a)
        {
            RequireScene();
            List<double[]> loops = GetLoops(a);
            double z0 = GetDouble(a, "z0", 0);
            double z1 = GetDouble(a, "z1", 0);
            if (z1 == 0) z1 = GetDouble(a, "height", 0);
            if (z1 < z0) { double t = z0; z0 = z1; z1 = t; }
            if (!(z1 > 0)) throw new Exception("prism 需要正的 z1/height");

            IZProfile profile = scene.CreateProfile();
            if (profile == null) throw new Exception("CreateProfile 返回空");
            double minx = double.MaxValue, miny = double.MaxValue, maxx = double.MinValue, maxy = double.MinValue;
            foreach (double[] pts in loops)
            {
                AddLoopToProfile(profile, pts);
                for (int i = 0; i + 1 < pts.Length; i += 2)
                {
                    if (pts[i] < minx) minx = pts[i];
                    if (pts[i] > maxx) maxx = pts[i];
                    if (pts[i + 1] < miny) miny = pts[i + 1];
                    if (pts[i + 1] > maxy) maxy = pts[i + 1];
                }
            }

            IZPart part = NewPart();
            IZPartFeatureMgr fm = (IZPartFeatureMgr)part;
            fm.CreateExtrudeFeature(eZOperationType.Z_UNITE, false, z1, 0.0, 0.0, profile,
                eZFeatureProfileRelType.Z_FEATURE_PROFILE_ABSORB);
            part.Update();
            DeleteProfileCurves(profile);

            if (z0 > 1e-9)
            {
                // 用独立长方体切掉 z=0..z0，得到 z=[z0,z1] 的拉伸体
                double m = 10.0;
                IZPart tool = MakeBlockPart(minx - m, miny - m, 0, maxx + m, maxy + m, z0);
                part.Boolean(tool, eZOperationType.Z_SUBTRACT);
                part.Update();
            }
            return PartResult(StorePart(part));
        }

        private static object CmdSpin(Dictionary<string, object> a)
        {
            RequireScene();
            List<double[]> loops = GetLoops(a);
            double angle = GetDouble(a, "angle", Math.PI * 2);
            IZProfile profile = scene.CreateProfile();
            if (profile == null) throw new Exception("CreateProfile 返回空");
            foreach (double[] pts in loops) AddLoopToProfile(profile, pts);
            IZPart part = NewPart();
            IZPartFeatureMgr fm = (IZPartFeatureMgr)part;
            fm.CreateSpinFeature(eZOperationType.Z_UNITE, false, profile,
                eZFeatureProfileRelType.Z_FEATURE_PROFILE_ABSORB, angle, false);
            part.Update();
            DeleteProfileCurves(profile);
            return PartResult(StorePart(part));
        }

        private static object CmdBoolean(Dictionary<string, object> a)
        {
            IZPart target = GetPart(a, "target");
            string toolId = GetString(a, "tool");
            IZPart tool = GetPart(a, "tool");
            string op = GetString(a, "op").ToLowerInvariant();
            eZOperationType eop;
            if (op == "unite" || op == "union" || op == "add") eop = eZOperationType.Z_UNITE;
            else if (op == "subtract" || op == "cut" || op == "sub") eop = eZOperationType.Z_SUBTRACT;
            else if (op == "intersect" || op == "intersection") eop = eZOperationType.Z_INTERSECT;
            else throw new Exception("未知布尔操作: " + op);
            target.Boolean(tool, eop);
            target.Update();
            parts.Remove(toolId);
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["ok"] = true;
            r["op"] = op;
            return r;
        }

        private static double[] GetBBox(IZPart part)
        {
            object bodiesObj;
            part.GetActiveBodies(true, out bodiesObj);
            Array bodies = bodiesObj as Array;
            if (bodies == null || bodies.Length == 0) throw new Exception("零件没有活动 body");
            IZBody body = bodies.GetValue(0) as IZBody;
            if (body == null) throw new Exception("活动 body 不能转换为 IZBody");
            object boxObj = body.GetBoundingBox();
            return ToDoubles(boxObj, 6);
        }

        private static Dictionary<string, object> MeasurePart(IZPart part)
        {
            double[] b = GetBBox(part);
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["min"] = new double[] { b[0], b[1], b[2] };
            r["max"] = new double[] { b[3], b[4], b[5] };
            r["size"] = new double[] { b[3] - b[0], b[4] - b[1], b[5] - b[2] };
            return r;
        }

        private static object CmdMeasure(Dictionary<string, object> a)
        {
            string id = a.ContainsKey("id") && GetString(a, "id").Length > 0
                ? GetString(a, "id")
                : (parts.Count > 0 ? FindFirstPartId() : "");
            if (id.Length == 0) throw new Exception("没有可测量的零件");
            if (!parts.ContainsKey(id)) throw new Exception("找不到零件 " + id);
            return MeasurePart(parts[id]);
        }

        private static string FindFirstPartId()
        {
            foreach (string k in parts.Keys) return k;
            return "";
        }

        private static object CmdSave(Dictionary<string, object> a)
        {
            RequireScene();
            string path = GetString(a, "path");
            if (path.Length == 0) throw new Exception("save 需要 path");
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            // 先删除旧文件，避免 CAXA 弹覆盖确认模态框
            if (File.Exists(path)) File.Delete(path);
            scene.SaveAs(path, eZLinksSaveOptions.Z_LINKS_SAVE_ALL, true);
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["path"] = path;
            r["exists"] = File.Exists(path);
            r["bytes"] = File.Exists(path) ? new FileInfo(path).Length : 0;
            return r;
        }

        private static object CmdCapture(Dictionary<string, object> a)
        {
            RequireScene();
            string path = GetString(a, "path");
            if (path.Length == 0) throw new Exception("capture 需要 path");
            int w = (int)GetDouble(a, "width", 1200);
            int h = (int)GetDouble(a, "height", 900);
            if (w < 16) w = 16;
            if (h < 16) h = 16;
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            if (File.Exists(path)) File.Delete(path);
            // 注意：CAXA 的 ExportImage 即使路径叫 .png，写出的也是 BMP 字节流；
            // 由 Node 侧转换成真正的 PNG。
            scene.ExportImage(path, eZImageFormat.Z_IMAGE_PNG, w, h, true);
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["path"] = path;
            r["exists"] = File.Exists(path);
            r["bytes"] = File.Exists(path) ? new FileInfo(path).Length : 0;
            return r;
        }

        private static object CmdShutdown(Dictionary<string, object> a)
        {
            bool quit = GetBool(a, "quit", true);
            bool didQuit = false;
            if (quit && booted && startedByHost)
            {
                try
                {
                    if (appType != null && appObj != null)
                        appType.InvokeMember("Quit", BindingFlags.InvokeMethod, null, appObj, null);
                    didQuit = true;
                }
                catch { }
                if (launchedProcess != null)
                {
                    try
                    {
                        if (!launchedProcess.HasExited)
                        {
                            launchedProcess.WaitForExit(3000);
                            if (!launchedProcess.HasExited) launchedProcess.Kill();
                        }
                    }
                    catch { }
                }
            }
            appObj = null;
            appType = null;
            baseApp = null;
            doc = null;
            scene = null;
            booted = false;
            parts.Clear();
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["quit"] = didQuit;
            return r;
        }

        private static void QuitAppIfOurs()
        {
            if (booted && startedByHost && appType != null && appObj != null)
            {
                try { appType.InvokeMember("Quit", BindingFlags.InvokeMethod, null, appObj, null); }
                catch { }
            }
        }

        // ------------------------------------------------------------- helpers --
        private static Dictionary<string, object> PartResult(string id)
        {
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["id"] = id;
            return r;
        }

        private static string GetString(Dictionary<string, object> a, string key)
        {
            if (!a.ContainsKey(key) || a[key] == null) return "";
            return Convert.ToString(a[key]);
        }

        private static double GetDouble(Dictionary<string, object> a, string key)
        {
            return GetDouble(a, key, double.NaN);
        }

        private static double GetDouble(Dictionary<string, object> a, string key, double def)
        {
            if (!a.ContainsKey(key) || a[key] == null) return def;
            return Convert.ToDouble(a[key]);
        }

        private static bool GetBool(Dictionary<string, object> a, string key, bool def)
        {
            if (!a.ContainsKey(key) || a[key] == null) return def;
            object v = a[key];
            if (v is bool) return (bool)v;
            string s = Convert.ToString(v).ToLowerInvariant();
            return s == "1" || s == "true" || s == "yes";
        }

        private static double[] ToDoubles(object o, int minCount)
        {
            Array arr = o as Array;
            if (arr == null) throw new Exception("需要数值数组");
            if (arr.Length < minCount) throw new Exception("数组长度不足，需要 " + minCount);
            double[] d = new double[arr.Length];
            for (int i = 0; i < arr.Length; i++) d[i] = Convert.ToDouble(arr.GetValue(i));
            return d;
        }
    }
}
