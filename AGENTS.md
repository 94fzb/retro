新增界面用 React TSX，复用运行器的组件和样式。共享逻辑用 TypeScript，浏览器入口走现有 Vite 编译打包流程。浏览器与 native / WASM 之间的桥也优先用 TypeScript。只有宿主明确要求直接加载手写 JavaScript 时，才保留薄的 .js 入口。
