"""Austrian regional building silhouettes. World units and colours match the terrain kit."""
from functools import partial
import math

from lmgen.kit import Model, mat
from . import cellkit as ck, hexscene
from .settlements import housing_estate

CREAM, SAND, PINK = ck.WALLS[0],ck.WALLS[1],ck.WALLS[3]
TILE, BRICK, SLATE = ck.ROOFS_RED[2], ck.ROOFS_RED[3], ck.ROOFS_GREY[0]
TIMBER, DARK, CHALK = ck.WOOD, ck.WOOD_DARK, '#fff2d6'
GLASS = '#384959'

def box(m, x,y,z, w,d,h, c):
    return m.box(w,d,h,(x,y,z),mat(c))

def roof(m,x,y,z,w,d,h,c,hip=.02,over=.028):
    m.gable(w,d,h,(x,y,z),mat(c),hip=hip,overhang=over)

def pane(m,x,y,z,axis='x',w=.047,h=.064,deep_glass=True,trim=None):
    along = axis=='x'  # an x-running wall faces south; a y-running wall faces west
    if trim:
        box(m,x,y,z-.006, w*1.65 if along else .016, .016 if along else w*1.65,h+.012,trim)
    box(m,x-(0 if along else .009),y-(.009 if along else 0),z,
           w if along else .012,.012 if along else w,h,GLASS if deep_glass else '#435260')

def door(m,x,y,z,w,h,axis='x',arch=False):
    box(m,x,y,z,w if axis=='x' else .018,.018 if axis=='x' else w,h,DARK)
    if arch:
        # A masonry arch on top of the rectangular door, laid in the facade plane.
        m.arch(w+.044,.025,h*.63,h+.048,(x,y,z),mat(CHALK),rot_z=0 if axis=='x' else 90,n=10,rise=w*.43)

def chimney(m,x,y,z):
    box(m,x,y,z,.048,.05,.118,'#a56c52')
    box(m,x,y,z+.105,.06,.063,.019,ck.STONE)

def wing(m,x,y,w,d,h,c,r,hip=.12,rise=.11):
    box(m,x,y,0,w,d,h,c)
    roof(m,x,y,h,w,d,rise,r,hip)
    for i in range(max(1,round(w/.17))):
        n=max(1,round(w/.17))
        pane(m,x+w*((i+.5)/n-.5),y-d/2,.079,deep_glass=i%3!=2)
    if d>.26:
        for j in (-.23,.23):
            pane(m,x-w/2,y+d*j,.082,'y')

def tree(m,x,y,height,orchard=False):
    if orchard:
        ck.deciduous(m,x,y,height,'#74904d')
    else:
        ck.spruce(m,x,y,height,'#476c50')

def farm(m, v):
    # Hipped roofs join around a genuinely open square; the front gateway has a vaulted head.
    w,d=(1.0,.95) if v==0 else (1.12,.84)
    depth=.22
    r,c=(BRICK,CREAM) if v==0 else (TILE,SAND)
    for side in (-1,1):
        wing(m,0,side*(d-depth)/2,w,depth,.205,c,r,.12,.12)
        cx=side*(w-depth)/2
        box(m,cx,0,0,depth,d-2*depth,.202,c)
        m.gable(d-depth,depth,.12,(cx,0,.205),mat(r),rot_z=90,hip=.10,overhang=.018)
        for j in (-.17,0,.17): pane(m,cx-depth/2,j,.082,'y')
    door(m,0,-d/2-.013,0,.14,.145,arch=True)
    chimney(m,.28,d/2-depth/2,.29)
    if v:
        tree(m,.66,.50,.37,True)
        tree(m,.82,.27,.31,True)

def balcony(m,x,y,z,length,axis='x'):
    along=axis=='x'
    box(m,x,y,z,length if along else .12,.12 if along else length,.027,TIMBER)
    ox,oy=(0,-.054) if along else (-.054,0)
    box(m,x+ox,y+oy,z+.105,length if along else .018,.018 if along else length,.022,DARK)
    for i in range(1+round(length/.064)):
        u=length*(i/round(length/.064)-.5)
        box(m,x+ox+(u if along else 0),y+oy+(0 if along else u),z+.023,
            .032 if along else .014,.014 if along else .032,.080,TIMBER)

def einhof(m,v):
    w,d,h=(1.06,.50,.39) if v==0 else (.91,.61,.415)
    box(m,0,0,0,w,d,.206,CREAM)
    box(m,0,0,.206,w,d,h-.206,'#94684b' if v else TIMBER)
    roof(m,0,0,h,w,d,.12 if not v else .15,SLATE if v else ck.ROOF_SHINGLE,hip=0,over=.075)
    for i in range(5):
        x=(i-2)*w/5.9
        pane(m,x,-d/2,.085,deep_glass=i%2==0,trim='#7a5946')
        if i<4: pane(m,x,-d/2,.265,h=.09)
    # The return wall is exposed when the house turns ninety degrees on its plot.
    for x in (-w*.32,0,w*.32):
        pane(m,x,d/2+.017,.08,trim='#7a5946')
        pane(m,x,d/2+.017,.269,h=.076)
    for x in (-w/2,w/2):
        m.slab_xz([(-d/2,0),(d/2,0),(0,.118 if not v else .145)],.015,
                  (x,0,h),mat('#916c4e'),rot_z=90)
    for y in (-d*.24,d*.24):
        pane(m,-w/2,y,.09,'y',trim=TIMBER)
        pane(m,-w/2,y,.27,'y')
    balcony(m,-w*.075,-d/2-.055,.21,w*.76)
    if v: balcony(m,-w/2-.06,0,.21,d*.92,'y')
    else:
        box(m,w*.37,-d/2-.014,.012,.18,.028,.18,DARK)
    chimney(m,w*.25,.06,h+.064)

def block(m,v):
    lot=int(m.name.rsplit('-',1)[1])
    # Perimeter wings step around the courtyard. Strong horizontal cornices and an occupied corner.
    w,d,t=1.10,.94,.24
    palette=[SAND,'#c9ae8c',PINK,'#cfbc9e']
    for i,(x,y,a,b) in enumerate(((0,-(d-t)/2,w,t),(0,(d-t)/2,w,t),
                                   (-(w-t)/2,0,t,d-2*t),((w-t)/2,0,t,d-2*t))):
        h=(.36 if v==0 else .43)+(.027 if i==1 else 0)
        box(m,x,y,0,a,b,h,palette[(v+i+lot)%4])
        for z in (.07,h*.52,h-.022):
            box(m,x,y,z,a+.022,b+.022,.018,CHALK)
        if a>=b: roof(m,x,y,h,a,b,.11,SLATE if v==0 else BRICK,.16,.018)
        else: m.gable(b+t,a,.11,(x,y,h),mat(SLATE if v==0 else BRICK),rot_z=90,hip=.12)
        for axis,l in (('x',a),('y',b)):
            n=max(1,round(l/.12))
            for j in range(n):
                u=l*((j+.5)/n-.5)
                for k in range(3):
                    pane(m,x+(u if axis=='x' else -a/2),y+(-b/2 if axis=='x' else u),
                         .047+k*(h-.055)/3,axis,.040,.055,deep_glass=(i+j+2*k)%4==0)
    if v==0 and lot in (0,3):
        x,y=-w/2+.02,-d/2+.03
        m.cyl(.106,.46,(x,y,0),mat(PINK),n=8)
        m.lathe([(.124,0),(.111,.043),(.084,.091),(.039,.13),(0,.16)],(x,y,.46),mat('#598b7c'),n=8)
        pane(m,x,y-.102,.33,w=.048,h=.064)
    elif v:
        box(m,.02,-d/2-.017,.03,.24,.05,.40,SAND)
        m.pyramid(.29,.16,.105,(.02,-d/2,.43),mat(BRICK))
        for x in (-.054,.085): pane(m,x,-d/2-.047,.28,w=.048,h=.087)
    for x in (-.32,.22): chimney(m,x,d*.37,.46)

def streck(m,v):
    # Narrow gable addresses the street; living and service ranges run into the plot.
    w,d=1.22,.32
    box(m,0,0,0,w,d,.235,CREAM if not v else SAND)
    roof(m,0,0,.235,w,d,.13,TILE if not v else BRICK,0,.025)
    m.slab_xz([(-d/2,0),(d/2,0),(0,.127)],.015,(-w/2-.01,0,.235),mat(CREAM if not v else SAND),rot_z=90)
    for y in (-.078,.078): pane(m,-w/2-.012,y,.082,'y',.047,.081,trim='#71866c')
    for x in (-.43,-.24): pane(m,x,-d/2,.09,trim='#71866c')
    for x in (.13,.40): door(m,x,-d/2-.012,.002,.145,.166)
    for x in (-.43,-.24): pane(m,x,d/2+.023,.09,trim='#71866c')
    for x in (.13,.40): box(m,x,d/2+.009,.002,.145,.024,.166,DARK)
    if v:
        # A positive-Y gallery faces the lane in this layout.
        for x in (-.48,-.22,.05,.28): box(m,x,d/2+.16,0,.033,.033,.192,CHALK)
        roof(m,-.1,d/2+.088,.188,.80,.18,.046,BRICK,0,.009)
        roof(m,-.1,-d/2-.088,.196,.80,.17,.04,BRICK,0,.005)
        for x in (-.48,-.22,.05,.28): box(m,x,-d/2-.16,0,.029,.029,.205,CHALK)
    else:
        box(m,-w/2-.007,-.277,0,.024,.19,.172,'#809780')
    chimney(m,-.30,.045,.31)

def cellar(m,v):
    # Small limewashed press houses present their gables to the lane.
    for j in range(4 if not v else 3):
        n=4 if not v else 3
        x=(j-(n-1)/2)*.32
        y=.042*math.sin(j*2.3) + (.11*j if v else 0)
        width=.243+(.022 if j%2 else 0)
        h=.175+(j%2)*.035
        c=[CREAM,'#d6c4a2',CHALK,'#e0cd9b'][j]
        box(m,x,y,0,width,.35,h,c)
        m.gable(.373,width,.112,(x,y,h),mat([TILE,BRICK,'#896a51'][j%3]),rot_z=90,overhang=.015)
        m.slab_xz([(-width/2,0),(width/2,0),(0,.109)],.012,(x,y-.183,h),mat(c))
        door(m,x,y-.187,0,.094,.123,arch=True)
        pane(m,x+.081,y-.179,.087,w=.028,h=.043)
        if j%2==0: pane(m,x-.004,y-.19,h+.014,w=.037,h=.043)
    if v:
        for j in range(4): 
            x=.53+j*.079
            box(m,x,.52,0,.018,.018,.16,DARK)
            ck.bush(m,x,.52,.071,'#889552')

def hut(m,v):
    w,d=(.69,.42) if v==0 else (.63,.46)
    box(m,0,0,0,w,d,.095,'#aaa08a')
    box(m,0,0,.095,w,d,.18,'#946c52')
    for i in range(4):
        box(m,0,0,.101+i*.045,w+.015,d+.015,.012,'#7c5740')
    roof(m,0,0,.28,w,d,.14 if v else .095,ck.ROOF_SHINGLE if v else SLATE,0,.069)
    for x in (-.21,.16): pane(m,x,-d/2-.022,.15,w=.066,h=.076,trim=DARK)
    door(m,-.027,-d/2-.02,.067,.10,.157)
    pane(m,-w/2-.016,0,.145,'y',.076,.081,trim=DARK)
    chimney(m,.17,.05,.34)
    if v:
        wing(m,.48,.20,.28,.24,.13,TIMBER,SLATE,0,.065)
    else:
        for j in range(4):
            box(m,-.42+j*.19,-.37,0,.026,.026,.115,DARK)
        box(m,-.135,-.37,.067,.60,.018,.023,TIMBER)
    tree(m,.34,.76,.46)

# (screen-relative ground position in hex widths, orientation, scale)
LAYOUTS={
 'vierkanthof': [[(-.16,.045,8,1),(.19,.20,75,.82),(.13,-.18,2,.72)],
                 [(-.16,.15,-12,.99),(.12,-.14,12,.93)]],
 'einhof': [[(-.12,.12,-8,1.1),(.16,-.15,12,.82)],
            [(-.18,-.06,7,.85),(.10,.17,80,1.07),(.18,-.23,75,.60)]],
 'gruenderzeit': [[(*hexscene.to_hex((x,y,0)),0,s) for x,y,s in
                   [(-.67,-.62,1.0),(-.67,.63,.9),(.68,-.62,.92),(.68,.63,.87)]],
                 [(*hexscene.to_hex((x,y,0)),0,s) for x,y,s in
                   [(-.70,-.62,1.02),(-.7,.61,.85),(.69,-.61,.89),(.69,.61,1.0)]]],
 'streckhof': [[(-.20,-.075,8,.95),(.025,.02,8,1),(.22,.145,8,.91)],
              [(-.16,.105,83,1),(.035,-.04,83,.96),(.18,-.18,83,.85)]],
 'kellergasse': [[(-.12,.12,-9,1.03),(.12,-.09,-9,.96)],
                [(-.16,-.03,6,.98),(.16,.17,6,1.06)]],
 'alm': [[(-.035,.05,-8,1.09)],[(.03,.08,8,1.04),(-.14,-.12,80,.68)]]
}
BUILD={'vierkanthof':farm,'einhof':einhof,'gruenderzeit':block,'streckhof':streck,'kellergasse':cellar,'alm':hut}
def village(cell,family,v):
    # Translucent lane geometry forms the street front and lets real terrain show through.
    if family=='gruenderzeit':
        for path in [[(-1.37,0),(1.38,0)],[(0,-1.24),(0,1.24)]]:
            cell.dec.ribbon(path,.17,.004,mat('#beb3a2'))
    elif family in ('streckhof','kellergasse','vierkanthof','einhof','alm'):
        paths={
          'streckhof': ([(-.32,.005),(-.12,.098),(.095,.198),(.22,.26)] if not v else
                        [(-.34,.199),(-.20,.10),(.00,-.036),(.17,-.182),(.28,-.265)]),
          'kellergasse': ([(-.30,.214),(-.14,.155),(.012,.056),(.13,-.042),(.32,-.138)] if not v else
                          [(-.30,.022),(-.18,.046),(-.025,.056),(.10,.20),(.29,.22)]),
          'vierkanthof':[(-.34,.21),(-.16,.165),(.0,.065),(.12,-.04),(.25,-.048)],
          'einhof':[(-.27,.21),(-.10,.16),(.017,.048),(.18,-.061),(.26,-.11)],
          'alm':[(-.21,.18),(-.13,.15),(-.063,.12),(-.032,.075)]}
        cell.dec.ribbon([cell.at(x,y)[:2] for x,y in paths[family]],.12 if family=='kellergasse' else .08,.004,mat('#c2b699'))
    for i,(x,y,angle,scale) in enumerate(LAYOUTS[family][v]):
        m=Model(f'{family}-{i}')
        BUILD[family](m,v)
        m.root.location=cell.at(x,y)
        m.root.rotation_euler.z=math.radians(angle)
        m.root.scale=(scale,)*3
        m.root.parent = cell.obj.root
    return {"decal_alpha": 0.67 if family == "gruenderzeit" else 0.58}


REGIONAL = {
    'vierkanthof-1': partial(village, family='vierkanthof', v=0),
    'einhof-1': partial(village, family='einhof', v=0),
    'einhof-2': partial(village, family='einhof', v=1),
    'gruenderzeit-1': partial(village, family='gruenderzeit', v=0),
    'gruenderzeit-2': partial(village, family='gruenderzeit', v=1),
    'streckhof-1': partial(village, family='streckhof', v=0),
    'kellergasse-1': partial(village, family='kellergasse', v=0),
    'alm-1': partial(village, family='alm', v=0),
    'housing-estate-1': housing_estate,
}
