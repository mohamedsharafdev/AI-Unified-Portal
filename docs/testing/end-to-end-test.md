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
1. Sign in as **Huda Saleh**. **Studio > Case Workflow > New service**. Name `Business cards`, category `Administration`, **Create**.
2. Fill the Arabic name `بطاقات العمل`, descriptions and Arabic category.
3. Under **Who can request it**, change *Everyone* to **A group** and pick `Business card requesters`. **Save draft**.
4. Go back to the change (link at the top). **Edit** the form: **Add field > Number**, label `Number of boxes` / `عدد العلب`, key `boxes`, switch **Required** on. **Save draft**.
5. Back to the change. **Edit** the approval flow. Stage 1 is *Line manager*. Press **Add stage**: name `Department head` / `مدير الإدارة`, key `department_head`, Approver **Requester's department head**. **Save draft**.
6. Back to the change: **Check** (no problems), **Send for review**.
7. Sign in as **Sara Khalil**, open the same change (Studio > Case Workflow > Changes), **Publish**.
8. **Check:** sign in as **Khalid Nasser**: the service is **not** on his Home page.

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
1. سجّل الدخول باسم **Huda Saleh**. **الاستوديو > سير عمل الطلبات > خدمة جديدة**. الاسم `Business cards`، التصنيف `Administration`، ثم **إنشاء**.
2. أدخل الاسم العربي `بطاقات العمل` والوصفين والتصنيف العربي.
3. تحت **من يمكنه الطلب**، غيّر *الجميع* إلى **مجموعة** واختر `Business card requesters`. ثم **حفظ المسودة**.
4. عُد إلى التغيير (الرابط أعلى الصفحة). **تعديل** النموذج: **إضافة حقل > رقم**، التسمية `Number of boxes` / `عدد العلب`، المفتاح `boxes`، وفعّل **مطلوب**. ثم **حفظ المسودة**.
5. عُد إلى التغيير. **تعديل** مسار الموافقة. المرحلة الأولى *المدير المباشر*. اضغط **إضافة مرحلة**: الاسم `Department head` / `مدير الإدارة`، المفتاح `department_head`، والمعتمد **مدير إدارة مقدم الطلب**. ثم **حفظ المسودة**.
6. عُد إلى التغيير: **فحص** (لا مشكلات)، ثم **إرسال للمراجعة**.
7. سجّل الدخول باسم **Sara Khalil**، وافتح التغيير نفسه (الاستوديو > سير عمل الطلبات > التغييرات)، ثم **نشر**.
8. **تحقق:** سجّل الدخول باسم **Khalid Nasser**: الخدمة **لا** تظهر في صفحته الرئيسية.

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
