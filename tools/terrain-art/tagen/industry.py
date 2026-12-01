"""One industrial parcel per tile. All dimensions are in the regional kit's world units."""
from functools import partial

from lmgen.kit import mat
from tagen import cellkit as kit

CREAM, SAND = kit.WALLS[:2]
BRICK, TILE = kit.ROOFS_RED[3], kit.ROOFS_RED[2]
SLATE = kit.ROOFS_GREY[0]
IRON, GLASS, ZINC, JADE = '#414c55', '#587b83', '#c5c8bb', '#69948b'
OCHRE, ASPHALT, WOOD = '#d99e54', '#817e73', kit.WOOD

def box(m, x, y, z, w, d, h, colour):
    m.box(w, d, h, (x,y,z), mat(colour))

def cyl(m,x,y,z,r,h,colour,top=None):
    m.cyl(r,h,(x,y,z),mat(colour),n=20,r_top=top)

def rod(m,a,b,r,c):
    m.rod(a,b,r,mat(c),n=10)

def pipe(m,points,r,colour):
    for a,b in zip(points,points[1:]):
        rod(m,a,b,r,colour)

def shed(m,x,y,w,d,h,c,roof=SLATE,flat=False):
    box(m,x,y,0,w,d,h,c)
    if flat:
        box(m,x,y,h,w+.045,d+.045,.038,roof)
    else:
        m.gable(w,d,.14,(x,y,h),mat(roof),overhang=.035)
    # A clerestory stripe visible above the loading doors on the south facade.
    box(m,x,y-d/2-.012,h*.63,w*.9,.026,h*.19,GLASS)
    for j in range(5):
        box(m,x+(j-2)*w*.18,y-d/2-.022,h*.62,.026,.03,h*.22,c)
    for j in (-.24,.24):
        box(m,x+j*w,y-d/2-.019,0,w*.16,.035,h*.52,IRON)
    for j in (-.24,.24):
        box(m,x-w/2-.009,y+j*d,.08,.022,d*.28,h*.44,GLASS)

def stack(m,x,y,h,brick=True):
    c=BRICK if brick else IRON
    cyl(m,x,y,0,.102,h,c,.068)
    for frac in (.70,.88):
        rad=.102-.034*frac+.003
        cyl(m,x,y,h*frac,rad,h*.073,CREAM if brick else ZINC,rad-.002)
    cyl(m,x,y,h-.009,.079,.029,c)
    cyl(m,x,y,h+.020,.052,.002,IRON)

def steel(m,v):
    fx,fy=(-.52,.34) if v==1 else (.43,.36)
    # Flared belly, tapered shaft, bustle ring and downcomer.
    m.lathe([(.25,0),(.24,.26),(.33,.45),(.29,.63),(.18,.95),(.145,1.16)],(fx,fy,0),mat(BRICK),n=16)
    for z,r in ((.24,.262),(.45,.35),(.91,.21),(1.14,.16)):
        cyl(m,fx,fy,z,r,.052,IRON)
    box(m,fx,fy,1.18,.38,.36,.055,ZINC)
    pipe(m,[(fx,fy,1.19),(fx,fy,1.41),(fx+.3,fy,1.34),(fx+.46,fy,.48),(fx+.65,fy,.48)],.065,IRON)
    for off in (-.16,.16):
        rod(m,(fx+off,fy-.27,.18),(fx+off,fy-.27,1.15),.025,ZINC)
    for j in range(2):
        x=(-.14+j*.28) if v==1 else (-.64+j*.27)
        cyl(m,x,.69,0,.117,.73,IRON)
        m.lathe([(.117,0),(.112,.06),(.068,.103),(0,.122)],(x,.69,.73),mat(ZINC),n=16)
    shed(m,.04,-.46,1.72,.63,.32,BRICK if v==1 else SAND,SLATE)
    if v==1:
        shed(m,.83,.08,.48,.46,.22,SAND)
        stack(m,.83,.57,1.28)
    else:
        stack(m,-.91,.32,1.05,False)
        stack(m,-.92,-.01,.84,False)
        # Inclined charging conveyor over trestles.
        rod(m,(-1,-.13,.24),(.39,.32,1.05),.082,OCHRE)
        for x,y,h in ((-.77,-.06,.35),(-.28,.10,.64)):
            box(m,x,y,0,.048,.11,h,IRON)

def tank(m,x,y,r,h,c=CREAM):
    cyl(m,x,y,0,r+.025,.046,IRON)
    cyl(m,x,y,.042,r,h,c)
    for k in (.17,.83):
        cyl(m,x,y,.042+h*k,r+.008,.018,ZINC)
    z=h+.042
    m.lathe([(r+.013,0),(r,.026),(r*.15,.067),(0,.069)],(x,y,z),mat(ZINC),n=24)
    cyl(m,x,y,z+.064,r*.14,.027,SLATE)
    # Access ladder against the visible shell.
    for dx in (-.021,.021):
        rod(m,(x+dx,y-r-.01,.04),(x+dx,y-r-.01,z+.045),.008,IRON)
    for frac in (.22,.46,.70,.94):
        rod(m,(x-.022,y-r-.012,z*frac),(x+.022,y-r-.012,z*frac),.007,IRON)

def refinery(m,v):
    if v==1:
        tank(m,-.52,-.30,.405,.38)
        tank(m,.42,-.36,.31,.31)
        tank(m,-.37,.54,.29,.30)
    else:
        for x,y,r,h in [(-.64,-.32,.35,.29),(.20,-.48,.32,.33),(.76,.03,.27,.30),(-.68,.48,.28,.28)]:
            tank(m,x,y,r,h)
    for i in range(2 if v==1 else 1):
        x,y=(.35+i*.37,.49) if v==1 else (.07,.49)
        h=1.24-i*.38 if v==1 else 1.05
        cyl(m,x,y,0,.092,h,ZINC,.080)
        for frac in (.24,.50,.77,.91):
            cyl(m,x,y,h*frac,.134,.034,SLATE)
            cyl(m,x,y,h*frac+.034,.13,.015,OCHRE)
        pipe(m,[(x,y,h),(x,y,h+.09),(x+.16,y,h+.09),(x+.16,y,.20)],.024,IRON)
    for j in range(2):
        y=.09+j*.095
        pipe(m,[(-.87,y,.09),(.69,y,.09),(.69,.32,.09)],.025,OCHRE if j==0 else JADE)

def teeth(m,x,y,w,d,h,n,wall,metal):
    box(m,x,y,0,w,d,h,wall)
    step=w/n
    for j in range(n):
        left=x-w/2+j*step
        m.slab_xz([(0,0),(step,0),(.045,.196),(0,.18)],d+.04,(left,y,h),mat(metal))
        # The vertical northlight face faces west, towards the studio.
        box(m,left-.005,y,h+.011,.022,d,.143,GLASS)
        for k in (-.35,0,.35):
            box(m,left-.015,y+k*d,h,.018,.024,.167,ZINC)
        box(m,left+.015,y,h+.173,.059,d+.04,.027,CREAM)
    for j in range(n*2):
        xx=x-w/2+(j+.5)*w/(n*2)
        box(m,xx,y-d/2-.012,.09,.093,.024,.133,GLASS)

def factory(m,v):
    if v==1:
        teeth(m,-.03,0,1.91,1.08,.33,5,BRICK,SLATE)
        shed(m,.59,-.72,.70,.31,.18,SAND,JADE,True)
        stack(m,.88,.72,.77)
    else:
        teeth(m,-.34,-.25,1.30,.84,.32,4,CREAM,JADE)
        teeth(m,.42,.49,1.25,.54,.38,3,BRICK,SLATE)
        shed(m,.71,-.38,.50,.49,.17,BRICK,ZINC,True)
        box(m,-.82,.42,0,.23,.22,.46,BRICK)
        box(m,-.82,.42,.46,.26,.25,.08,SLATE)

def truck(m,x,y,c):
    box(m,x,y,0,.126,.43,.045,IRON)
    box(m,x,y+.057,.044,.142,.31,.115,CREAM)
    box(m,x,y-.165,.042,.14,.115,.10,c)
    box(m,x,y-.225,.087,.118,.013,.044,GLASS)
    for k in (-.145,.145):
        rod(m,(x-.078,y+k,.042),(x+.078,y+k,.042),.037,IRON)

def logistics(m,v,parcel):
    x,y,w,d,h=(0,.24,1.98,.87,.34) if v==1 else (-.24,.31,1.51,.93,.37)
    box(parcel,0,-.46,0,2.16,.92,.018,ASPHALT)
    shed(m,x,y,w,d,h,SAND if v==1 else CREAM,ZINC if v==1 else SLATE,True)
    for j in range(4):
        bay=x+(j-1.5)*w/4.6
        box(m,bay,y-d/2-.025,.022,.197,.063,.19,IRON)
        box(m,bay,y-d/2-.060,.033,.144,.014,.15,SLATE)
        box(parcel,bay,-.62,.018,.013,.39,.008,SAND)
        if (j in (0,2) if v==1 else j in (1,2,3)):
            truck(m,bay+.077,y-d/2-.28,TILE if j%2==0 else JADE)
    for j in range(3):
        box(m,x+(j-1)*.39,y+.09,h+.04,.23,.11,.064,CREAM)
    if v==2:
        shed(m,.76,.52,.44,.51,.26,BRICK,JADE,True)
        for j in range(2):
            box(m,.77,-.32+j*.21,.02,.43,.165,.17,BRICK if j==0 else JADE)

def log_deck(m,x,y):
    for z,n in ((.060,5),(.148,4),(.230,3)):
        for j in range(n):
            yy=y+(j-(n-1)/2)*.093
            rod(m,(x-.37,yy,z),(x+.37,yy,z),.055,WOOD)
            rod(m,(x-.385,yy,z),(x-.365,yy,z),.052,OCHRE)

def pulp(m,v,parcel):
    shed(m,.06,.29,1.72,.66,.37,CREAM if v==1 else BRICK,JADE if v==1 else SLATE)
    stack(m,.78,.73,1.18 if v==1 else 1.32)
    if v==1:
        for x in (-.70,-.32):
            m.lathe([(.10,0),(.18,.25),(.18,.64),(.095,.75),(.066,.81)],(x,-.20,0),mat(ZINC),n=16)
            cyl(m,x,-.20,.50,.187,.033,JADE)
        log_deck(m,.39,-.50)
    else:
        log_deck(m,-.53,-.53)
        log_deck(m,-.58,-.015)
        cyl(m,.55,-.33,0,.28,.19,CREAM)
        cyl(m,.55,-.33,.19,.24,.014,'#779997')
        rod(m,(.32,-.33,.23),(.78,-.33,.23),.023,IRON)
        tank(m,-.86,.76,.185,.66,ZINC)
    # Low quay coping, bollards and timber fenders. Water comes from the map.
    box(parcel,0,-.84,0,2.15,.12,.055,'#b2ab98')
    for j in range(5):
        x=(j-2)*.46
        box(m,x,-.90,0,.065,.076,.098,WOOD)

def works(cell, model, variant, parcel=False):
    """Register the works and its local yard in the same hex frame."""
    pivot = cell.at(0, 0.052)
    cell.obj.root.location = pivot
    cell.dec.root.location = pivot
    if parcel:
        model(cell.obj, variant, cell.dec)
    else:
        model(cell.obj, variant)
    return {"decal_alpha": 1.0}


INDUSTRY = {
    'steel-1': partial(works, model=steel, variant=1),
    'steel-2': partial(works, model=steel, variant=2),
    'refinery-1': partial(works, model=refinery, variant=1),
    'factory-1': partial(works, model=factory, variant=1),
    'factory-2': partial(works, model=factory, variant=2),
    'logistics-2': partial(works, model=logistics, variant=2, parcel=True),
    'pulp-1': partial(works, model=pulp, variant=1, parcel=True),
}
