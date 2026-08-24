export function shouldHideWindowOnClose(isQuitting, hasTray = true) {
  return !isQuitting && hasTray;
}

export function createTrayMenuTemplate({
  locale = "en",
  appName = "RBX Control",
  showWindow,
  hideWindow,
  quit,
}) {
  const isChinese = locale.toLowerCase().startsWith("zh");

  return [
    {
      label: isChinese ? `打开 ${appName}` : `Open ${appName}`,
      click: showWindow,
    },
    {
      label: isChinese ? "隐藏窗口" : "Hide Window",
      click: hideWindow,
    },
    { type: "separator" },
    {
      label: isChinese ? "退出" : "Quit",
      click: quit,
    },
  ];
}
