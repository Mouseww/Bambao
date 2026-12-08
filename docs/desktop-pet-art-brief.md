# 桌面宠物形象需求单(交给图片生成模型或画师)

状态:需求整理,未实现。关联设计稿 `docs/desktop-pet.md`。2026-12-08 起皮肤格式采用 Petdex 兼容的精灵图集。

## 一、角色定位

- **名字**:Bambao(八宝只是中文读音辅助)。
- **身份**:桌面宠物。它是 agent 状态和权限确认的常驻界面,不是装饰,所以每个姿态都要让人一眼读出状态。
- **性格**:懒懒的、安静克制、有点困,不吵不过度卖萌。
- **与品牌一致**:黑耳、白脸、黑眼圈,和已定稿的应用图标是同一个熊猫。

## 二、两个形象方向(先选一个主攻)

| 方向 | 描述 |
|---|---|
| **A. 懒懒熊猫(默认)** | 设计师玩偶风的熊猫,圆润,黑耳白脸,身体比头小一号,四肢黑色粗壮,从黑色肩部自然长出 |
| **B. 熊猫玩偶装女孩** | 二次元女孩穿熊猫连体睡衣(kigurumi),帽子带耳朵,帽檐压低,有点困 |

## 三、硬性要求(来自历次否决意见)

1. **花纹是同一个连续表面上的颜色分区**。眼圈、口鼻、肩部黑带不能像贴上去的零件。
2. **眼圈是一整个光滑的蛋形**,不能是两团拼起来的。
3. **瞳孔要大、深色,带柔和高光**。看得到眼白或瞳孔小会显得吓人。
4. **每个表情都要有嘴**,小一点没关系。
5. **身体不要太胖**,头相对小一点,四肢自然渐细。手臂长度要够到大脑袋(托腮、捂眼要成立)。
6. **不要把白色胸口画成 T 恤**。白胸、黑肩、黑臂一气呵成。
7. **掌垫、脚垫画在肢体上**,不是另外贴的圆。
8. **不加鼻子腮红**(默认关),"太儿童"被否决过。眼神是主要表情。
9. **女孩款避坑**:
   - 帽子不能是罩着小脸的白色大气球,要贴头,帽檐有厚度。
   - 头发要蓬松的波波头,切口圆润,不能又薄又平。
   - 皮肤要明亮干净,不能发灰。
   - 肚子上不要有像眼睛的斑点。
   - 眼睛要大。
10. **风格参考**:用户给过的 6 张图(线稿熊猫贴纸、3D 抱臂熊猫、手绘 emoji 熊猫、三张熊猫连体衣女孩三视图),生成时作风格参考。

## 四、必须产出的内容

最终交付物是一个 **Petdex 兼容的 v2 精灵图集**(格式细节见 `desktop-pet.md` 的"皮肤包格式"):

- `spritesheet.webp`(或 png),**8 列 x 11 行,每帧 192x208,整图 1536x2288**,透明背景。
- `pet.json`。
- 每行一个状态,帧数固定,多余格子留空。

**行定义(状态名与帧数不能改)**

| 行 | 状态 | 帧数 | 画面(Bambao 熊猫) |
|---|---|---|---|
| 0 | idle | 6 | 懒洋洋坐着或趴着,呼吸、眨眼、偶尔打哈欠 |
| 1 | running-right | 8 | 向右小跑(拖动宠物时用) |
| 2 | running-left | 8 | 向左小跑 |
| 3 | waving | 4 | 招手,引起注意 |
| 4 | jumping | 5 | 开心:蓄力、起跳、顶点、落下、站稳(对应"做完了") |
| 5 | failed | 8 | 皱眉,捂头或无奈(对应"失败") |
| 6 | waiting | 6 | 耐心等待的待机变体,托腮 |
| 7 | running | 6 | 抱着笔记本敲,专注(对应"干活") |
| 8 | review | 6 | 专注检查、思考 |
| 9 | sleep(扩展行) | 6 | 蜷着睡,Zzz(对应"勿扰") |
| 10 | ask(扩展行) | 6 | **举牌,微微晃动,眼神望向用户**(对应"需要你确认",最重要) |

**优先级**:先做行 0、7、10、4、5、9(Bambao 的 6 个状态),再做 3、6、8,最后做 1、2。

**制作流程建议**(图片生成模型不能稳定直接出整张网格图):

1. 先出角色基准图:正面全身、3/4 侧面、背面,纯色背景。选定一张。
2. 以基准图为参考,**逐帧或逐关键姿态**生成高分辨率单图(每张一个姿态)。
3. 用脚本把单图缩放、居中对齐、去背景,拼成 1536x2288 图集。对齐脚本由我来写。
4. 动画帧数不够时,允许少于上表帧数(会按时长拉伸),但 idle、ask、sleep 不要少于 4 帧。
5. 保留每个姿态的高分辨率原图,用于设置页预览和海报。

**其他(P1,不在图集里)**:托腮思考、靠在窗口边、探头露出屏幕边缘、抱着竹子、转身背对。以后作为独立皮肤动作再加。

**女孩款额外**:按工作模式换装(写代码穿卫衣戴耳机、写作戴眼镜拿笔、居家服、睡衣)。每套衣服是一个独立皮肤包,同一张脸。

## 五、技术约束

- **帧很小(192x208)**:轮廓必须一眼可读,细节要简化。眼圈、耳朵、举的牌这类大形状要清楚,细线条和小花纹会糊掉。这和"高清"要求有冲突:图集本身就是小图,所以**同时保留高清原图**,设置页预览和宣传图用原图。
- **背景**:最终图集透明。生成时用纯色(推荐纯绿 #00FF00)便于抠图,边缘干净,无投影、无渐变。
- **一致性**:比例、花纹位置、配色在所有帧里不变。
- **站位**:每帧里角色脚底线固定在同一高度,身体中心固定,否则播放时会抖。
- **构图**:角色完整,四周留白,不裁切耳朵和脚;举的牌、笔记本、Zzz 也要在 192x208 之内。
- **每张生成图一个姿态、一个角色**,不要拼成多格图。
- **许可**:原创,不使用任何现有 IP。`pet.json` 里写明作者和许可。

## 六、提示词

**主角色基准图(方向 A)**
```
A designer-toy style lazy panda character, full body, front view, neutral standing pose. Round egg-shaped head slightly smaller than the sturdy body, black round ears, white face, one smooth egg-shaped black eye patch on each side (single continuous shape, not two blobs), large dark pupils with soft white highlights, small gentle mouth, no blush, no nose decoration. White chest flowing into black shoulders and black arms, tapered natural limbs, painted paw pads and foot pads on the limbs. Markings are colour regions on one continuous surface, not separate stuck-on pieces. Sleepy, calm, quiet personality. Clean sticker-style illustration, soft shading, high resolution, solid flat green background, no shadow, centered with generous margin.
```

**主角色基准图(方向 B)**
```
Anime-style girl wearing a panda kigurumi onesie, full body, front view, neutral standing pose. Snug hood hugging the head with thick rim and round black panda ears, hood brim pulled slightly low, sleepy half-lidded large eyes, puffy rounded bob haircut with smooth rounded cut edge visible under the hood, bright clean healthy skin tone (not grey), white onesie with black arms, black legs and black feet, plain white belly with no spots. Soft cel shading, high resolution, solid flat green background, centered, generous margin, no shadow.
```

**姿态图(附基准图作参考)**
```
Same character as the reference image, keep proportions, markings and colours identical. Pose: [holding up a small blank sign with both paws, gently leaning, eyes looking at the viewer]. Solid flat green background, no shadow, full body, centered.
```
括号内可替换为:`curled up asleep with small Zzz` / `hugging a laptop and typing, focused` / `stretching both arms up, satisfied` / `frowning, holding head with both paws` / `yawning, lying lazily on its belly`。

**负面提示词**
```
extra limbs, separate floating eye patches, stuck-on pieces, visible sclera, tiny pupils, blush, rosy cheeks, T-shirt-like chest band, fat body, short stubby arms, grey skin, balloon-like oversized hood, thin flat hair, eye-like spots on belly, watermark, text, multi-panel sheet, cropped ears, background scenery, drop shadow
```

## 七、使用建议

1. 先只出基准图,选定一张,再用它作参考图出所有姿态,否则角色会漂。
2. 生成结果达不到要求时,把本单交给画师。
3. 先出 6 个核心状态,通过后再做扩展姿态和表情。
4. 选定方向后再做运行时部分(读取 Petdex 兼容皮肤包、状态映射、交互、桌宠窗口),不再用代码画角色。

## 八、动作帧:用视频模型出循环,不要用补帧工具

2026-12-08 实测结论:

| 工具 | 结果 |
|---|---|
| RIFE(本机 Intel 核显可跑) | 在"站立 → 举手"这类手臂大幅移动的两张图之间,中间帧手臂消失、边缘发绿重影,不可用。只适合位移很小的动作 |
| ToonCrafter | 动漫补帧效果最好,但要 24GB 以上显存,本机没有显卡 |
| Wan 2.1 首尾帧 | 只是把两张图变形过渡,不理解动作含义 |
| **图生视频(Gemini 或同类)** | 走路 GIF 已验证可用,角色一致,绿幕可抠。**采用这条路** |

做法:把对应的姿态图作为首帧交给视频模型,出 2 到 4 秒循环,另存为 `docs/images/pet/clips/<状态名>.gif`(或 mp4),状态名用 `idle`、`running`、`ask`、`jumping`、`failed`、`waiting`、`waving`、`review`、`sleep`。`scripts/pet/build_skin.py` 会自动检测、抠绿幕、找首尾衔接最好的位置、取帧替换程序动画。

视频提示词通用前缀:

```
Animate this exact character, keep face, hair, hood and colours identical. Solid flat #00FF00 green background stays unchanged, static camera, no camera movement, no zoom, no shadow, full body stays in frame. Chibi anime style, smooth hand-drawn animation, seamless loop: the last frame returns to the pose of the first frame. Motion:
```

各状态的动作描述:

| 状态 | 动作 |
|---|---|
| idle | `breathing gently, slowly blinks once, head tilts slightly, tiny sleepy sway` |
| running(干活) | `typing on the laptop with both hands, fingers moving, eyes glancing at the screen, head nods slightly` |
| ask | `holding the wooden sign, slowly raises it a little and lowers it again, worried eyes blink, body sways gently` |
| jumping | `crouches slightly, jumps up with both arms raised and happy closed eyes, lands softly and returns to the crouch` |
| failed | `shakes head side to side with eyes squeezed shut, hands pressed on head, sweat drop wobbles` |
| waiting | `chin on hands, slow blink, gentle sway, ear of the hood twitches once` |
| waving | `waves one hand left and right, friendly sleepy smile, body sways slightly` |
| review | `moves the magnifying glass slightly side to side while squinting, other hand taps the chin` |
| sleep | `sleeping curled up, chest rising and falling slowly, small Zzz letters float up and fade` |
| running-left | 用 running-right 镜像,不用单独出 |
