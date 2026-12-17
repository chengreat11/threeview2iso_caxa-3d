// CAXA 3D 适配层（COM 接口尚未接入，先定接口与契约）。
//
// 设计目标：把"建模配方（recipe）"翻译成 CAXA 3D 的操作序列，而不是让上层关心 COM 细节。
// 上层只调用：
//   const caxa = createCaxaAdapter({ visible: true });
//   await caxa.connect();
//   await caxa.newScene();
//   for (const step of recipe) await caxa.applyStep(step);
//   await caxa.save('out/part.ics');
//   const png = await caxa.capture('out/iso.png');
//   await caxa.close();
//
// 接入 COM 时（Windows）：可选 winax / 直接 PowerShell 调用 CAXA 3D 的 COM 自动化接口。
// 历史踩坑（迁移自旧经验，adapter 内必须兜住）：
//   1. 长方体/块 的 z 偏移可能被忽略 → 需要时用"建 0~H 再切底"的规避；
//   2. 带圆弧的拉伸轮廓会让 CAXA 卡死 → 圆/圆角一律离散成点列再拉伸；
//   3. 另存同名文件可能弹"是否覆盖"模态框卡住主线程 → 用带版本号的新文件名，或先删旧文件；
//   4. 每次布尔后要回读包围盒校验（measure），不要只信调用返回。

export class NotConnectedError extends Error {}

export function createCaxaAdapter(options = {}) {
  const state = { connected: false, options };
  const todo = (name) => {
    throw new NotConnectedError(
      `CAXA COM 适配器尚未接入（${name}）。当前只提供接口占位，见 src/adapters/caxa/README.md`,
    );
  };
  return {
    get connected() {
      return state.connected;
    },
    async connect() { return todo('connect'); },
    async newScene() { return todo('newScene'); },
    // 把 recipe 的单个步骤（extrude_profile / boss / bore / add_prism / cut_box ...）翻成 CAXA 操作
    async applyStep(/* step */) { return todo('applyStep'); },
    async measure() { return todo('measure'); },
    async save(/* path */) { return todo('save'); },
    async capture(/* path, opts */) { return todo('capture'); },
    async close() { state.connected = false; },
  };
}

// 兼容旧名
export const CaxaAdapter = { create: createCaxaAdapter };
