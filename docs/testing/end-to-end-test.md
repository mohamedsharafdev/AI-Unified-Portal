# End-to-end test: from a new employee to a rejected request

[العربية في الأسفل](#اختبار-شامل-من-موظف-جديد-إلى-طلب-مرفوض)

This is the full Case Workflow test on your computer. You add an employee from the (mock) Active Directory, give them permission to use a new service, design the service and its approval flow, then follow one request from approver to approver and check that the emails and Teams messages arrive.

Everything runs locally with `docker compose up --build` (see [local-testing.md](../local-testing.md)). Start from a fresh demo (`docker compose down -v` first), because Noura can be added only once.

## What is running

| Address | What it is |
|---|---|
| http://localhost:5173/?tenant=demo | The portal |
| https://localhost:8443 | Test sign-in page (accept its certificate once) |
| http://localhost:8025 | **Mailpit**: every email the portal sends lands here |
| https://localhost:8443/teams | Teams stand-in: every Teams message the portal sends |

The test sign-in page also plays **Active Directory**: it holds the people, their department, manager and groups. The portal reads it every hour and when you press **Sync now**.

## People in the demo directory

| Person | Department | Manager | In the test |
|---|---|---|---|
| Omar Haddad | Sales | Faisal | Studio admin; Noura's line manager |
| Faisal Al Harbi | Sales (head) | none | Department head of Sales |
| Noura Al Shehri | Sales | Omar | New employee: **not in the portal yet** |
| Huda Saleh | Human resources | Mariam | Designs services in the Studio |
| Sara Khalil | Finance (head) | none | Publishes services (maker-checker) |
| Khalid Nasser | Procurement | Omar | Not allowed to use the new service |

## Steps

### 1. Add the employee (Omar)
1. Sign in as **Omar Haddad**. Open **Studio**, then **People** under Administration.
2. Check the **Directory** box says *Connected* and shows the last sync time.
3. Press **Add from directory**, type `Noura`, press **Add** next to *Noura Al Shehri*.
4. **Check:** her page shows Department **Sales** (*From directory*), Manager **Omar Haddad**, and *"Department head" steps go to Faisal Al Harbi.*
5. Optional: open **Departments**: Sales has head Faisal; Procurement sits under Sales.

### 2. Give permission to use the service (Omar)
1. **Studio > Groups and roles > New group**, name it `Business card requesters`, **Create group**.
2. In **Add a person** type `Noura`, choose her, press **Add**.

### 3. Design the service and its approval flow (Huda, then Sara)

The Studio designs a service on **one page with numbered steps** across the top: **Details**, **Who can request**, **Form**, **Approval**, **After approval**, **Review and send**. Press **Next** at the bottom to move on: the step you leave is saved for you. You can also click any step number to jump to it.

**3a. Create the service (Huda)**
1. Sign out, then sign in as **Huda Saleh**.
2. Open **Studio**, then **Case Workflow**.
3. Press **New service**. A small window opens.
4. Type these values, then press **Start designing**:

   | Box | Type exactly |
   | --- | --- |
   | Name | `Business cards` |
   | Code | leave what appears (`business-cards`) |
   | Category | `Administration` |

   The service page opens on step 1, **Details**.

**3b. Details (step 1)**
1. Fill these boxes:

   | Box | Type |
   | --- | --- |
   | Service name (Arabic) | `بطاقات العمل` |
   | Description (English) | `Order printed business cards.` |
   | Description (Arabic) | `اطلب طباعة بطاقات العمل.` |
   | Category (Arabic) | `الشؤون الإدارية` |

2. Press **Next: Who can request**.

**3c. Who can request (step 2)**
1. Change **Everyone** to **A group**, then pick **Business card requesters** in the list next to it.
2. Press **Next: Form**.

**3d. Form (step 3): add "Number of boxes"**
1. Press **Add field**, then choose **Number**. The new field is selected and its settings show on the side.
2. Fill the settings:

   | Setting | What to do |
   | --- | --- |
   | Label (English) | type `Number of boxes` |
   | Label (Arabic) | type `عدد العلب` |
   | Key | delete what is there and type `boxes` (only these five letters) |
   | Required | click the switch so it turns on (coloured) |

3. Press **Next: Approval**.

**3e. Approval (step 4): add the department head**
1. The flow shows one stage, **Line manager**. Click it, then press **Add stage**. A new stage appears after it and is selected.
2. Fill the stage settings:

   | Setting | What to do |
   | --- | --- |
   | Stage name | type `Department head` |
   | Stage name (Arabic) | type `مدير الإدارة` |
   | Stage key | delete what is there and type `department_head` |
   | Approver (under **Approvers**) | change **Requester's line manager** to **Requester's department head** |

3. Press **Next: After approval**, leave that step as it is, and press **Next: Review and send**.

**3f. Review and send (step 6, Huda)**
1. The page lists what goes to review together (the form, the approval flow and the service). Press **Send for review**.
2. A blue box **Waiting for review** appears, and **Automatic check** says **No problems found**. If it shows a red **ERROR** line instead, it names the step to fix: click that step at the top, fix it, and come back to step 6.

**3g. Publish (Sara)**
1. Sign out, then sign in as **Sara Khalil**.
2. Open **Studio**, **Case Workflow**, then the **Changes** tab. Open the change in review (its title starts with *New service: Business cards*).
3. Press **Publish**.

**3h. Check who sees it**
1. Sign out, then sign in as **Khalid Nasser**. *Business cards* is **not** on his Home page (he is not in the group).

**To start over:** on the service page press **Discard draft** (top right), then **New service** again.

### 4. The employee asks (Noura, in Arabic)
1. Sign in as **Noura Al Shehri**, switch to **العربية**. Find **بطاقات العمل** on Home (or type `بطاقات` in the search box).
2. Fill the details and the number of boxes, press **إرسال الطلب**. Note the number (REQ…).
3. **Check:** Mailpit (http://localhost:8025) has **تم استلام طلبك REQ…** to Noura.

### 5. Approvers (Omar, then Faisal)
1. **Check:** Mailpit has **Approval needed: REQ…** to Omar, and https://localhost:8443/teams shows the Teams message to Omar.
2. As **Omar**: **Inbox**, open the request, choose **Approve**, press **Approve**.
3. **Check:** Mailpit has **Approval needed: REQ…** to Faisal (the department head).
4. Sign in as **Faisal Al Harbi**: **Inbox**, open it, choose **Reject**, write a comment, press **Reject**.

### 6. The employee is told (Noura)
1. **Check:** Mailpit has **تم رفض طلبك REQ…** to Noura (Arabic, because she uses the portal in Arabic).
2. As Noura, open the request: status **مرفوض**, Faisal's comment is shown.
3. As Omar: **Studio > Notifications > Sent messages** lists every message and its status.

### Things to try next
- Edit a message in **Studio > Notifications** (both languages), press **Preview**, save, and send another request.
- In **People**, move Noura to another department by hand: her *Department head* changes; **Use directory values** puts it back.
- **Switch access off** for someone and try to sign in as them.

## The same test, automated

The browser test `web/e2e/full-scenario.spec.ts` does every step above and checks Mailpit and the Teams stand-in. With the portal running (fresh demo) and Node.js 22:

```
cd web
npm ci
npx playwright install chromium
npx playwright test e2e/full-scenario.spec.ts --project desktop
```

It takes about a minute. Add `SHOTS_DIR=shots` before `npx` to keep a screenshot of each step.

---

# اختبار شامل: من موظف جديد إلى طلب مرفوض

هذا اختبار كامل لسير عمل الطلبات على جهازك. تضيف موظفًا من الدليل النشط (Active Directory) التجريبي، وتمنحه صلاحية استخدام خدمة جديدة، وتصمم الخدمة ومسار اعتمادها، ثم تتابع طلبًا واحدًا من معتمد إلى آخر وتتأكد من وصول رسائل البريد ورسائل Teams.

يعمل كل شيء محليًا بالأمر `docker compose up --build` (راجع [local-testing.md](../local-testing.md)). ابدأ ببيانات تجريبية جديدة (نفّذ `docker compose down -v` أولًا)، لأن نورة تُضاف مرة واحدة فقط.

## ما الذي يعمل

| العنوان | الوصف |
|---|---|
| http://localhost:5173/?tenant=demo | البوابة |
| https://localhost:8443 | صفحة تسجيل الدخول التجريبية (اقبل شهادتها مرة واحدة) |
| http://localhost:8025 | **Mailpit**: كل رسالة بريد ترسلها البوابة تصل هنا |
| https://localhost:8443/teams | بديل Teams: كل رسالة Teams ترسلها البوابة |

صفحة تسجيل الدخول التجريبية تقوم أيضًا بدور **الدليل النشط**: فيها الموظفون وإداراتهم ومديروهم ومجموعاتهم. تقرأها البوابة كل ساعة وعند الضغط على **مزامنة الآن**.

## الموظفون في الدليل التجريبي

| الموظف | الإدارة | المدير | دوره في الاختبار |
|---|---|---|---|
| Omar Haddad | المبيعات | فيصل | مدير الاستوديو، والمدير المباشر لنورة |
| Faisal Al Harbi | المبيعات (رئيسها) | لا يوجد | مدير إدارة المبيعات |
| Noura Al Shehri | المبيعات | عمر | موظفة جديدة: **ليست في البوابة بعد** |
| Huda Saleh | الموارد البشرية | مريم | تصمم الخدمات في الاستوديو |
| Sara Khalil | المالية (رئيستها) | لا يوجد | تنشر الخدمات (مبدأ الفصل بين المُعِد والمعتمد) |
| Khalid Nasser | المشتريات | عمر | غير مسموح له باستخدام الخدمة الجديدة |

## الخطوات

### 1. إضافة الموظفة (عمر)
1. سجّل الدخول باسم **Omar Haddad**. افتح **الاستوديو** ثم **الموظفون** تحت قسم الإدارة.
2. تأكد أن مربع **الدليل** يظهر *متصل* مع وقت آخر مزامنة.
3. اضغط **إضافة من الدليل**، واكتب `Noura`، ثم اضغط **إضافة** بجانب *Noura Al Shehri*.
4. **تحقق:** صفحتها تُظهر الإدارة **Sales** (*من الدليل*)، والمدير **Omar Haddad**، وعبارة *خطوات "مدير الإدارة" تذهب إلى Faisal Al Harbi.*
5. اختياري: افتح **الإدارات**: مدير المبيعات فيصل، والمشتريات تتبع المبيعات.

### 2. منح صلاحية استخدام الخدمة (عمر)
1. **الاستوديو > المجموعات والأدوار > مجموعة جديدة**، وسمّها `Business card requesters`، ثم **إنشاء المجموعة**.
2. في **إضافة موظف** اكتب `Noura` واخترها ثم اضغط **إضافة**.

### 3. تصميم الخدمة ومسار الاعتماد (هدى، ثم سارة)

يصمم الاستوديو الخدمة في **صفحة واحدة بخطوات مرقمة** في الأعلى: **التفاصيل**، **من يمكنه الطلب**، **النموذج**، **الموافقات**، **بعد الموافقة**، **المراجعة والإرسال**. اضغط زر **التالي** في الأسفل للانتقال، وتُحفظ الخطوة التي تتركها تلقائيًا. ويمكنك أيضًا الضغط على رقم أي خطوة للانتقال إليها.

إذا كانت البوابة بالإنجليزية، فالأزرار بأسمائها الإنجليزية المكتوبة في القسم الإنجليزي أعلاه.

**3أ. إنشاء الخدمة (هدى)**
1. سجّل الخروج، ثم ادخل باسم **Huda Saleh**.
2. افتح **الاستوديو** ثم **سير عمل الطلبات**.
3. اضغط **خدمة جديدة**. تفتح نافذة صغيرة.
4. اكتب القيم التالية ثم اضغط **ابدأ التصميم**:

   | الخانة | اكتب بالضبط |
   | --- | --- |
   | الاسم | `Business cards` |
   | الرمز | اترك ما يظهر (`business-cards`) |
   | التصنيف | `Administration` |

   تفتح صفحة الخدمة على الخطوة 1، **التفاصيل**.

**3ب. التفاصيل (الخطوة 1)**
1. املأ الخانات:

   | الخانة | اكتب |
   | --- | --- |
   | اسم الخدمة (بالعربية) | `بطاقات العمل` |
   | الوصف (بالإنجليزية) | `Order printed business cards.` |
   | الوصف (بالعربية) | `اطلب طباعة بطاقات العمل.` |
   | التصنيف (بالعربية) | `الشؤون الإدارية` |

2. اضغط **التالي: من يمكنه الطلب**.

**3ج. من يمكنه الطلب (الخطوة 2)**
1. غيّر **الجميع** إلى **مجموعة**، ثم اختر **Business card requesters** من القائمة بجانبها.
2. اضغط **التالي: النموذج**.

**3د. النموذج (الخطوة 3): إضافة "عدد العلب"**
1. اضغط **إضافة حقل** ثم اختر **رقم**. يُحدَّد الحقل الجديد وتظهر إعداداته على الجانب.
2. املأ الإعدادات:

   | الإعداد | ماذا تفعل |
   | --- | --- |
   | العنوان (بالإنجليزية) | اكتب `Number of boxes` |
   | العنوان (بالعربية) | اكتب `عدد العلب` |
   | المفتاح | امسح الموجود واكتب `boxes` (هذه الكلمة فقط) |
   | مطلوب | اضغط المفتاح الصغير ليتفعّل (يتلوّن) |

3. اضغط **التالي: الموافقات**.

**3هـ. الموافقات (الخطوة 4): إضافة مدير الإدارة**
1. يظهر المسار بمرحلة واحدة **المدير المباشر**. اضغط عليها ثم اضغط **إضافة مرحلة**. تظهر مرحلة جديدة بعدها وتكون محددة.
2. املأ إعدادات المرحلة:

   | الإعداد | ماذا تفعل |
   | --- | --- |
   | اسم المرحلة | اكتب `Department head` |
   | اسم المرحلة (بالعربية) | اكتب `مدير الإدارة` |
   | مفتاح المرحلة | امسح الموجود واكتب `department_head` |
   | الموافق (تحت **الموافقون**) | غيّر **المدير المباشر لمقدم الطلب** إلى **مدير إدارة مقدم الطلب** |

3. اضغط **التالي: بعد الموافقة**، اترك هذه الخطوة كما هي، ثم اضغط **التالي: المراجعة والإرسال**.

**3و. المراجعة والإرسال (الخطوة 6، هدى)**
1. تعرض الصفحة ما سيُرسل للمراجعة معًا (النموذج ومسار الموافقة والخدمة). اضغط **إرسال للمراجعة**.
2. يظهر مربع أزرق **بانتظار المراجعة**، ويقول **الفحص التلقائي** إنه لا توجد مشكلات. إذا ظهر بدلًا من ذلك سطر أحمر **خطأ** فهو يذكر ما يجب إصلاحه: اضغط تلك الخطوة في الأعلى، أصلحها، ثم ارجع للخطوة 6.

**3ز. النشر (سارة)**
1. سجّل الخروج، ثم ادخل باسم **Sara Khalil**.
2. افتح **الاستوديو** ثم **سير عمل الطلبات** ثم تبويب **التغييرات**، وافتح التغيير الذي في المراجعة (عنوانه يبدأ بـ *خدمة جديدة: Business cards*).
3. اضغط **نشر**.

**3ح. التحقق ممن يرى الخدمة**
1. سجّل الخروج، ثم ادخل باسم **Khalid Nasser**: خدمة *بطاقات العمل* **لا** تظهر في صفحته الرئيسية (ليس في المجموعة).

**للبدء من جديد:** في صفحة الخدمة اضغط **تجاهل المسودة** (أعلى الصفحة)، ثم **خدمة جديدة** مرة أخرى.

### 4. الموظفة تقدم الطلب (نورة، بالعربية)
1. سجّل الدخول باسم **Noura Al Shehri** وبدّل إلى **العربية**. ستجد **بطاقات العمل** في الصفحة الرئيسية (أو اكتب `بطاقات` في مربع البحث).
2. املأ التفاصيل وعدد العلب، ثم اضغط **إرسال الطلب**. سجّل رقم الطلب (REQ…).
3. **تحقق:** في Mailpit (http://localhost:8025) رسالة **تم استلام طلبك REQ…** إلى نورة.

### 5. المعتمدون (عمر، ثم فيصل)
1. **تحقق:** في Mailpit رسالة **Approval needed: REQ…** إلى عمر، وفي https://localhost:8443/teams رسالة Teams إلى عمر.
2. باسم **عمر**: **صندوق الوارد**، افتح الطلب، اختر **موافقة**، ثم اضغط **موافقة**.
3. **تحقق:** في Mailpit رسالة **Approval needed: REQ…** إلى فيصل (مدير الإدارة).
4. سجّل الدخول باسم **Faisal Al Harbi**: **صندوق الوارد**، افتح الطلب، اختر **رفض**، واكتب تعليقًا، ثم اضغط **رفض**.

### 6. إبلاغ الموظفة (نورة)
1. **تحقق:** في Mailpit رسالة **تم رفض طلبك REQ…** إلى نورة (بالعربية لأنها تستخدم البوابة بالعربية).
2. باسم نورة افتح الطلب: الحالة **مرفوض** ويظهر تعليق فيصل.
3. باسم عمر: **الاستوديو > الإشعارات > الرسائل المرسلة** تعرض كل رسالة وحالتها.

### تجارب إضافية
- عدّل رسالة في **الاستوديو > الإشعارات** (باللغتين)، واضغط **معاينة**، ثم احفظ وقدّم طلبًا آخر.
- في **الموظفون** انقل نورة يدويًا إلى إدارة أخرى: يتغير *مدير الإدارة*، و**استخدام بيانات الدليل** يعيدها.
- **أوقف الدخول** لموظف وحاول تسجيل الدخول باسمه.

## الاختبار نفسه بشكل آلي

اختبار المتصفح `web/e2e/full-scenario.spec.ts` ينفذ كل الخطوات أعلاه ويتحقق من Mailpit ومن بديل Teams. مع تشغيل البوابة (ببيانات جديدة) ووجود Node.js 22:

```
cd web
npm ci
npx playwright install chromium
npx playwright test e2e/full-scenario.spec.ts --project desktop
```

يستغرق نحو دقيقة. أضف `SHOTS_DIR=shots` قبل `npx` لحفظ صورة لكل خطوة.
