import json
G=[]
def grp(name,mode,s,note=""):
    items=[]
    for line in s.strip().split("\n"):
        p=line.split("|"); f=float(p[0])
        items.append({"n":p[1],"f":f/1000 if mode=="AM" else f,"m":mode,"note":p[2] if len(p)>2 else note})
    G.append({"tab":"Broadcast","group":name,"items":items})
grp("Brisbane AM","AM","""612|ABC Radio Brisbane (4QR)
693|SENQ 693 (4KQ)
792|ABC Radio National (4RN)
882|4BC News Talk|On 882 since Oct 2021
936|ABC NewsRadio (4PB)
1008|4TAB Racing Radio
1053|SEN Track (HPON narrowcast)
1116|4BH|On 1116 since Oct 2021
1197|Switch 1197 (community)
1296|Reading Radio (4RPH)""")
grp("Brisbane FM","WFM","""93.3|SBS Radio (4SBSFM)
94.9|River 94.9 (Ipswich)
96.5|Rise 96.5 (community)
97.3|KIIS 97.3
98.1|4EB Global (ethnic community)
98.9|98.9 FM (4AAA, Indigenous community)
99.7|Bridge FM 99.7 (Redcliffe)
100.3|Bay FM (Wynnum / Redlands)
101.1|101FM Logan (4CBL)
101.5|Caboolture Community FM
102.1|4ZZZ
103.7|4MBS Classic FM
104.5|Triple M Brisbane
105.3|B105
106.1|ABC Classic
106.9|Nova 106.9
107.7|triple j""")
grp("Gold Coast FM","WFM","""88.5|ABC Classic
89.3|4CRB (community)
90.1|ABC Radio National
90.9|Sea FM
91.7|ABC Gold Coast
92.5|Triple M Gold Coast (4GLD)
94.1|94.1FM|Listing site only; not confirmed in ACMA area list
95.7|ABC NewsRadio
97.7|triple j
99.4|Rebel FM|Listing site only; not confirmed in ACMA area list
100.6|The Breeze|Listing site only; not confirmed in ACMA area list
102.9|Hot Tomato
105.7|Radio Metro
107.3|Juice 107.3""")
grp("Gold Coast AM","AM","""612|ABC Radio Brisbane|Brisbane transmitter; reception varies
693|SENQ 693|Brisbane transmitter
792|ABC Radio National|Brisbane transmitter
882|4BC News Talk|Brisbane transmitter
936|ABC NewsRadio|Brisbane transmitter
1008|4TAB Racing Radio|Brisbane transmitter
1116|4BH|Brisbane transmitter""")
grp("Sunshine Coast FM","WFM","""88.7|ABC Classic
89.5|triple j
90.3|ABC Sunshine Coast
91.1|Hot 91.1
91.9|Sea FM
92.7|Mix FM
94.5|ABC NewsRadio
96.1|Zinc 96.1
97.9|Hot FM (Noosa)
100.5|Retransmission 4NNN (Noosa)
101.3|Noosa Community Radio
102.5|Sea FM (Noosa)
103.3|Mix FM (Noosa)
104.9|Sunshine FM
106.5|Rhema FM (community)
107.1|4GY licence (Noosa)""")
grp("Sunshine Coast AM","AM","""612|ABC Radio Brisbane|Brisbane transmitter
792|ABC Radio National|Brisbane transmitter
693|SENQ 693|Brisbane transmitter
882|4BC News Talk|Brisbane transmitter
1116|4BH|Brisbane transmitter""")
CH={"9A":202.928,"9B":204.640,"9C":206.352,"9D":208.064,"8B":197.648}
def dab(name,ch,s,note=""):
    G.append({"tab":"DAB+","group":name,"items":[{"n":n,"f":CH[ch],"m":"DAB","ch":ch,"note":note} for n in s.split(",")]})
dab("Brisbane DAB+ 9A","9A","Nova 106.9,Nova Throwbacks,Smooth FM,The Rock,Coles Radio,News24 Radio,Radio TAB,4TAB 2,4TAB 4,KIIS 97.3,CADA,KIIS 90s,Chemist Warehouse Remix,GOLD Brisbane,Gold 80s,iHeartCountry,TikTok Trending,Elf Radio,Vision Christian Radio,SEN Fanatic,Triple M 80s,Triple M Classic Rock,Heart Hits,90s Soft Pop,Global (4EB),96.5 Inspire,Reading Radio")
dab("Brisbane DAB+ 9B","9B","B105,Triple M,Triple M Country,Triple M 90s,Triple M 2000s,Oldskool 80s,Oldskool 90s,RnB Fridays,Dance Hits,Blender Beats,Heart,Pop UK,4BC,4BH,NTS,SENQ 693,SEN Track,SEN Melbourne,Bunnings Tradio,Zed Digital,Switch 1197,4MBS Light,4ZZZ,Rise 96.5")
ABC="ABC Radio National,ABC NewsRadio,ABC Classic,triple j,Double J,triple j Unearthed,ABC Jazz,ABC Country,ABC Sport,ABC KIDS listen,SBS Radio 1,SBS Radio 2,SBS Radio 3,SBS Arabic24,SBS South Asian,SBS Chill,SBS PopAsia"
dab("Brisbane DAB+ 9C (ABC and SBS)","9C","ABC Radio Brisbane,"+ABC)
dab("Gold Coast DAB+ 9D","9D","Sea FM,Triple M Gold Coast,Triple M Classic Rock,Triple M 80s,Triple M 90s,Easy 80s Hits,Oldskool 90s Hits,RnB Fridays,Hot Tomato,Hot Tomato Gold,Hot Tomato Ripe,CADA")
dab("Gold Coast DAB+ 8B (ABC and SBS)","8B","ABC Gold Coast,"+ABC,"Block 8B is from a listing site")
S=[{"title":t,"url":u} for t,u in [
("ACMA MF and VHF radio by area served, July 2026","https://www.acma.gov.au/sites/default/files/2026-07/5%20MF%20%26%20VHF%20Radio%20by%20Area%20Served.pdf"),
("ACMA community radio licences","https://www.acma.gov.au/sites/default/files/2026-11/lic035_community_radio_broadcasting_licences.pdf"),
("Digital radio in Australia","https://en.wikipedia.org/wiki/Digital_radio_in_Australia"),
("Gold Coast station listing","https://liveradioau.com/radio/qld/gold-coast/"),
("ABC/SBS Gold Coast DAB+ launch","https://www.abc.net.au/about/media-centre/press-releases/abc-and-sbs-bring-digital-radio-dab-services-to-the-gold-coast/103886204"),
("4BH","https://en.wikipedia.org/wiki/4BH")]]
json.dump({"sources":S,"groups":G},open(__file__.replace("make_broadcast.py","mem_broadcast.json"),"w"),indent=1)
print(sum(len(g["items"]) for g in G))
