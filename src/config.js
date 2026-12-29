/** Platform configuration: URLs, selectors, and login checks */

// The WeChat dashboard spells its nickname class "acount" with one c.
const wechatAccount = '.mp_account_box .acount_box-nickname, .weui-desktop-account__nickname';
const smzdmAccount = 'h1.user-profile-card__name, .info-stuff-nickname, .nav-username.J_nav_username';

export const PLATFORMS = {
  sspai: {
    name: '少数派',
    icon: '/icons/sspai.ico',
    url: 'https://sspai.com/write',
    // Editor-specific elements are the most reliable login indicator
    loggedInSelector: 'textarea[placeholder*="标题"], input[placeholder*="标题"], .sspai-header-user',
    // Login check — use homepage (lighter, doesn't create draft)
    checkUrl: 'https://sspai.com',
    checkSelector: '.ss__custom__header__user__avatar',
    loggedOutSelector: 'button.ss__custom__header__btn__login',
    // Username from avatar img alt: <button class="ss__custom__header__user__avatar"> > img[alt="用户名"]
    usernameJs: 'document.querySelector(".ss__custom__header__user__avatar img")?.alt || ""',
  },
  zhihu: {
    name: '知乎',
    icon: '/icons/zhihu.ico',
    url: 'https://zhuanlan.zhihu.com/write',
    loggedInSelector: 'textarea[placeholder*="标题"], .AppHeader-profile, .AppHeader-profileAvatar, .PublishEditor',
    loginUrlPattern: /signin|login/,
    checkUrl: 'https://www.zhihu.com',
    checkSelector: '.AppHeader-profileAvatar, .AppHeader-profileEntry',
    // Username from avatar img alt: "点击打开XXX的主页"
    usernameJs: '(document.querySelector(".AppHeader-profileAvatar")?.alt || "").replace("点击打开","").replace("的主页","")',
  },
  wechat: {
    accountTimeout: 30000,
    name: '公众号',
    icon: '/icons/wechat.png',
    url: 'https://mp.weixin.qq.com/',
    converterUrl: 'https://md.doocs.org/',
    loggedInSelector: `${wechatAccount}, .new-creation__menu`,
    // /cgi-bin/home is the logged-in dashboard — do NOT include it here
    loginUrlPattern: /\/cgi-bin\/loginpage/,
    checkSelector: wechatAccount,
    loggedOutSelector: '.login_frame.input_login, .weui-desktop-global__info h4:text-is("登录")',
    usernameSelector: wechatAccount,
  },
  smzdm: {
    accountTimeout: 30000,
    name: '什么值得买',
    icon: '/icons/smzdm.ico',
    url: 'https://post.smzdm.com/tougao/',
    // "发布新文章" link is the most reliable indicator on tougao page
    loggedInSelector: 'a[href*="/edit/"], .release-new, .J_user_name',
    checkUrl: 'https://www.smzdm.com/user/',
    checkSelector: smzdmAccount,
    loggedOutSelector: '.app-header__guest .app-header__login:text-is("登录")',
    usernameSelector: smzdmAccount,
  },
  juejin: {
    name: '掘金',
    icon: '/icons/juejin.svg',
    url: 'https://juejin.cn/editor/drafts/new?v=2',
    // Editor elements confirm both login AND page ready
    loggedInSelector: '.title-input, .bytemd, .bytemd-editor',
    checkUrl: 'https://juejin.cn',
    checkSelector: '.main-header:not(.unauthorized) .avatar-wrapper img',
    loggedOutSelector: 'header.main-header.unauthorized',
    // Username from avatar img alt: "XXX的头像"
    usernameJs: '(document.querySelector(".avatar-wrapper img")?.alt || "").replace(/的头像$/, "")',
  },
  x: {
    accountTimeout: 30000,
    name: 'X',
    icon: '/icons/x.png',
    url: 'https://x.com/compose/articles',
    checkUrl: 'https://x.com/home',
    loggedInSelector: '[data-testid="AppTabBar_Profile_Link"], [data-testid="SideNav_AccountSwitcher_Button"]',
    loginUrlPattern: /\/i\/flow\/login/,
    checkSelector: '[data-testid="AppTabBar_Profile_Link"], [data-testid="SideNav_AccountSwitcher_Button"]',
    loggedOutSelector: 'input[name="username_or_email"][autocomplete~="username"]',
    // Username: @handle from profile link (most reliable), fallback to account switcher display name
    usernameJs: '(document.querySelector("[data-testid=AppTabBar_Profile_Link]")?.getAttribute("href")?.replace(/^\\//, "") || "").trim() || (document.querySelector("[data-testid=SideNav_AccountSwitcher_Button] [dir=ltr]")?.textContent || "").trim()',
  },
};

export const TIMEOUTS = {
  navigation: 30000,
  selector: 10000,
  login: 300000, // 5 minutes for manual login
  // Browser (CDP) connect — how long to wait for a freshly-spawned Chrome to
  // start listening on its remote-debugging port, and how often to retry.
  browserConnect: 20000,
  browserConnectInterval: 300,
  // Paste timing — clipboard API has no reliable DOM event to wait on,
  // so fixed delays are necessary. These values are tuned for typical machines;
  // increase if paste fails on slow systems.
  pasteBeforeKeys: 200,  // after click, before Ctrl+A/V — let editor gain focus
  pasteBetweenKeys: 100, // between Ctrl+A and Ctrl+V — let selection complete
  pasteAfterKeys: 300,   // after Ctrl+V — let editor process clipboard content
};
