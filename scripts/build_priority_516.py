# scripts/build_priority_516.py
# Builds private-data/kh_priority_516.json (516 Priority Communes + SA Critical Location roster)
# and tags p516=1 + grade on matching features in private-data/kh_boundaries.geojson.

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# 516 Priority Communes: (Province, District_code, District, Com_code, Commune, Grade, Region, Dealer)
RAW_516 = """Banteay Meanchey|109|Malai|10902|Malai|C|R5|PPT3
Banteay Meanchey|109|Malai|10905|Tuol Pongro|B|R5|PPT3
Banteay Meanchey|109|Malai|10906|Ta Kong|C|R5|PPT3
Banteay Meanchey|102|Mongkol Borei|10201|Banteay Neang|A|R5|BMC2
Banteay Meanchey|102|Mongkol Borei|10203|Chamnaom|B|R5|BMC2
Banteay Meanchey|102|Mongkol Borei|10206|Ou Prasat|B|R5|BMC2
Banteay Meanchey|102|Mongkol Borei|10207|Phnum Touch|C|R5|BMC2
Banteay Meanchey|102|Mongkol Borei|10209|Ruessei Kraok|A|R5|BMC2
Banteay Meanchey|102|Mongkol Borei|10211|Soea|B|R5|BMC2
Banteay Meanchey|105|Ou Chrov|10502|Koub|C|R5|PPT3
Banteay Meanchey|105|Ou Chrov|10509|Ou Beichoan|B|R5|PPT3
Banteay Meanchey|110|Paoy Paet|11001|Nimitt|A|R5|PPT3
Banteay Meanchey|110|Paoy Paet|11002|Paoy Paet|A+|R5|PPT3
Banteay Meanchey|110|Paoy Paet|11003|Phsar Kandal|A+|R5|PPT3
Banteay Meanchey|110|Paoy Paet|11004|Ou Chrov|A+|R5|PPT3
Banteay Meanchey|110|Paoy Paet|11005|Ou Reusey|A|R5|PPT3
Banteay Meanchey|103|Phnum Srok|10302|Poy Char|B|R5|PPR8
Banteay Meanchey|103|Phnum Srok|10303|Ponley|B|R5|PPR8
Banteay Meanchey|103|Phnum Srok|10305|Srah Chik|B|R5|PPR8
Banteay Meanchey|104|Preah Netr Preah|10402|Chob Vari|A|R5|PPR8
Banteay Meanchey|104|Preah Netr Preah|10409|Bos Sbov|C|R5|PPR8
Banteay Meanchey|106|Serei Saophoan|10602|Kampong Svay|A+|R5|BMC2
Banteay Meanchey|106|Serei Saophoan|10605|Ou Ambel|A+|R5|BMC2
Banteay Meanchey|106|Serei Saophoan|10607|Preah Ponlea|A|R5|BMC2
Banteay Meanchey|106|Serei Saophoan|10608|Tuek Thla|A|R5|BMC2
Banteay Meanchey|108|Svay Chek|10801|Phkoam|B|R5|PPR8
Banteay Meanchey|108|Svay Chek|10808|Roluos|D|R5|BMC2
Banteay Meanchey|107|Thma Puok|10701|Banteay Chhmar|A|R5|BMC2
Banteay Meanchey|107|Thma Puok|10704|Thma Puok|B|R5|BMC2
Battambang|205|Aek Phnum|20504|Preaek Luong|C|R4|BTB1
Battambang|205|Aek Phnum|20505|Peam Aek|B|R4|BTB1
Battambang|201|Banan|20103|Bay Damram|D|R4|BTB1
Battambang|201|Banan|20104|Chheu Teal|A|R4|BTB1
Battambang|201|Banan|20106|Phnum Sampov|B|R4|BTB1
Battambang|201|Banan|20107|Snoeng|A|R4|BTB1
Battambang|201|Banan|20108|Ta Kream|A|R4|BVL6
Battambang|203|Battambang|20301|Tuol Ta Ek|B|R4|BTB1
Battambang|203|Battambang|20302|Prek Preah Sdach|B|R4|BTB1
Battambang|203|Battambang|20303|Rottanak|A+|R4|BTB1
Battambang|203|Battambang|20304|Chomkar Somraong|A|R4|BTB1
Battambang|203|Battambang|20305|Sla Ket|B|R4|BTB1
Battambang|203|Battambang|20306|Kdol Doun Teav|C|R4|BTB1
Battambang|203|Battambang|20307|OMal|C|R4|BTB1
Battambang|203|Battambang|20308|wat Kor|A|R4|BTB1
Battambang|203|Battambang|20309|Ou Char|A|R4|BTB1
Battambang|203|Battambang|20310|Svay Por|A+|R4|BTB1
Battambang|204|Bavel|20401|Bavel|A|R4|BVL6
Battambang|204|Bavel|20402|Khnach Romeas|B|R4|BVL6
Battambang|204|Bavel|20403|Lvea|B|R4|BVL6
Battambang|204|Bavel|20406|Kdol Ta Haen|C|R4|BVL6
Battambang|204|Bavel|20409|Bouvel|B|R4|BVL6
Battambang|212|Kamrieng|21202|Boeng Reang|A+|R5|KRG7
Battambang|212|Kamrieng|21203|Ou Da|D|R5|KRG7
Battambang|212|Kamrieng|21204|Trang|D|R5|KRG7
Battambang|213|Koas Krala|21302|Kaos Krala|C|R4|MRS5
Battambang|206|Moung Ruessei|20601|Moung|A|R4|MRS5
Battambang|206|Moung Ruessei|20607|Kakaoh|B|R4|MRS5
Battambang|211|Phnum Proek|21102|Pech Chenda|A|R5|KRG7
Battambang|211|Phnum Proek|21103|Bour|B|R5|KRG7
Battambang|207|Rotonak Mondol|20701|Sdau|C|R4|BTB1
Battambang|207|Rotonak Mondol|20704|Traeng|A|R4|PLN4
Battambang|214|Rukh Kiri|21404|Sdok Pravoek|B|R4|MRS5
Battambang|209|Samlout|20902|Kampong Lpov|C|R4|VVG1
Battambang|209|Samlout|20904|Sung|E|R4|PLN4
Battambang|209|Samlout|20905|SamLout|D|R4|PLN4
Battambang|209|Samlout|20907|Ta Sanh|B|R4|PLN4
Battambang|210|Sampov Lun|21003|Ta Sda|D|R5|KRG7
Battambang|210|Sampov Lun|21004|Santepheap|A|R5|KRG7
Battambang|210|Sampov Lun|21005|Serei Mean Chey|D|R5|KRG7
Battambang|208|Sangkae|20801|Anlong Vil|B|R4|BTB1
Battambang|208|Sangkae|20805|Kampong Preah|B|R4|MRS5
Battambang|208|Sangkae|20808|Ou Dambang Muoy|B|R4|BTB1
Battambang|208|Sangkae|20809|Ou Dambang Pir|B|R4|BTB1
Battambang|208|Sangkae|20810|Vaot Ta Muem|B|R4|BTB1
Battambang|202|Thma Koul|20201|Ta Pung|B|R4|BVL6
Battambang|202|Thma Koul|20204|Chrey|C|R4|BTB1
Kampong Cham|301|Batheay|30106|Ph'av|B|R6|BTY8
Kampong Cham|301|Batheay|30109|Tang Krang|C|R6|BTY8
Kampong Cham|302|Chamkar Leu|30203|Cheyyou|C|R6|STT4
Kampong Cham|302|Chamkar Leu|30205|Spueu|B|R6|STT4
Kampong Cham|302|Chamkar Leu|30206|Svay Teab|A|R6|STT4
Kampong Cham|303|Cheung Prey|30308|Soutib|A|R6|BTY8
Kampong Cham|303|Cheung Prey|30309|Sramar|C|R6|BTY8
Kampong Cham|305|Kampong Cham|30503|Sambuor Meas|B|R6|KCM1
Kampong Cham|305|Kampong Cham|30504|Veal Vong|A|R6|KCM1
Kampong Cham|306|Kampong Siem|30601|Ampil|A|R6|KCM1
Kampong Cham|306|Kampong Siem|30609|Krala|C|R6|KCM1
Kampong Cham|313|Prey Chhor|31303|Chrey Vien|A|R6|KCM1
Kampong Cham|313|Prey Chhor|31304|Khvet Thum|D|R6|KCM1
Kampong Cham|313|Prey Chhor|31315|Trapeang Preah|B|R6|KCM1
Kampong Cham|314|Srei Santhor|31409|Preaek Pou|B|R1|PTM6
Kampong Cham|314|Srei Santhor|31410|Preaek Rumdeng|C|R1|PTM6
Kampong Cham|315|Stueng Trang|31501|Areaks Tnot|D|R6|STT4
Kampong Cham|315|Stueng Trang|31505|Me Sar Chrey|B|R6|STT4
Kampong Cham|315|Stueng Trang|31510|Preak Kak|A+|R6|STT4
Kampong Chhnang|401|Baribour|40102|Chhnok Tru|E|R4|KCG4
Kampong Chhnang|401|Baribour|40103|Chak|F|R4|KCG4
Kampong Chhnang|401|Baribour|40110|Ponley|C|R4|KCG4
Kampong Chhnang|403|Kampong Chhnang|40301|Phsar Chhnang|B|R4|KCG4
Kampong Chhnang|403|Kampong Chhnang|40302|Kampong Chhnang|A|R4|KCG4
Kampong Chhnang|403|Kampong Chhnang|40303|B'er|D|R4|KCG4
Kampong Chhnang|403|Kampong Chhnang|40304|Khsam|D|R4|KCG4
Kampong Chhnang|405|Kampong Tralach|40505|Longveaek|A|R4|KTL6
Kampong Chhnang|405|Kampong Tralach|40506|Ou Ruessei|A|R4|KTL6
Kampong Chhnang|405|Kampong Tralach|40507|Peani|C|R4|KTL6
Kampong Chhnang|405|Kampong Tralach|40508|Saeb|C|R4|KTL6
Kampong Chhnang|405|Kampong Tralach|40509|Ta Ches|B|R4|KTL6
Kampong Chhnang|406|Rolea B'ier|40601|Andoung Snay|C|R4|KCG4
Kampong Chhnang|406|Rolea B'ier|40603|Cheung Kreav|D|R4|KCG4
Kampong Chhnang|406|Rolea B'ier|40607|Pongro|C|R4|KCG4
Kampong Chhnang|406|Rolea B'ier|40610|Rolea B'ier|C|R4|KCG4
Kampong Chhnang|406|Rolea B'ier|40611|Srae Thmei|B|R4|KCG4
Kampong Chhnang|407|Sameakki Mean Chey|40705|Sedthei|C|R4|KTL6
Kampong Chhnang|407|Sameakki Mean Chey|40706|Svay|B|R4|KTL6
Kampong Chhnang|407|Sameakki Mean Chey|40707|Svay Chuk|B|R4|KTL6
Kampong Chhnang|407|Sameakki Mean Chey|40708|Tbaeng Khpos|B|R4|KTL6
Kampong Chhnang|408|Tuek Phos|40801|Akphivoadth|B|R4|KCG4
Kampong Speu|504|Aoral|50404|Sangkae Satob|B|R3|TPG2
Kampong Speu|501|Basedth|50101|Basedth|A|R3|KPS7
Kampong Speu|501|Basedth|50109|Pou Mreal|B|R3|KPS7
Kampong Speu|501|Basedth|50107|Pou Angkrang|B|R2|BTI6
Kampong Speu|501|Basedth|50114|Svay Rumpear|B|R3|KPS7
Kampong Speu|502|Chbar Mon|50205|Svay Kravan|A|R3|KSP3
Kampong Speu|502|Chbar Mon|50201|Chbar Mon|A|R3|KSP3
Kampong Speu|502|Chbar Mon|50203|Rokar Thum|A+|R3|KSP3
Kampong Speu|503|Kong Pisei|50303|Moha Ruessei|C|R3|KPS7
Kampong Speu|503|Kong Pisei|50311|Srang|B|R3|KPS7
Kampong Speu|503|Kong Pisei|50302|Chongruk|A|R2|BTI6
Kampong Speu|503|Kong Pisei|50305|Preah Nipean|B|R3|KPS7
Kampong Speu|503|Kong Pisei|50306|Prey Nheat|A|R3|KPS7
Kampong Speu|509|Odongk Maechay|50902|Veal Pong|B|R3|TPG2
Kampong Speu|509|Odongk Maechay|50901|Veang Chas|A|R1|CA1
Kampong Speu|509|Odongk Maechay|50904|Preah Srae|B|R3|TPG2
Kampong Speu|509|Odongk Maechay|50905|Khsem Khsant|A|R3|TPG2
Kampong Speu|506|Phnum Sruoch|50613|Traeng Trayueng|B|R3|SRA5
Kampong Speu|506|Phnum Sruoch|50606|Moha Sang|B|R3|KSP3
Kampong Speu|506|Phnum Sruoch|50607|Ou|B|R3|KSP3
Kampong Speu|506|Phnum Sruoch|50604|Kiri Voan|D|R3|KSP3
Kampong Speu|506|Phnum Sruoch|50614|Yeay Mao Pichnil|B|R3|SRA5
Kampong Speu|510|Samkkei Munichay|51004|Krang Chek|B|R3|KSP3
Kampong Speu|507|Samraong Tong|50713|Trapeang Kong|A+|R3|KSP3
Kampong Speu|507|Samraong Tong|50715|Voa Sar|B|R3|KSP3
Kampong Speu|507|Samraong Tong|50706|Roleang Kreul|B|R3|KPS7
Kampong Speu|508|Thpong|50801|Amleang|B|R3|TPG2
Kampong Thom|601|Baray|60103|Baray|B|R5|KTM8
Kampong Thom|601|Baray|60102|Ballangk|A+|R5|KTM8
Kampong Thom|602|Kampong Svay|60209|Trapeang Ruessei|A|R5|KTH2
Kampong Thom|602|Kampong Svay|60207|San Kor|A|R5|KTH2
Kampong Thom|604|Prasat Ballangk|60401|Doung|E|R5|KTH2
Kampong Thom|604|Prasat Ballangk|60405|Sala Visai|B|R5|KTH2
Kampong Thom|605|Prasat Sambour|60503|Sambour|A|R5|KTH2
Kampong Thom|606|Sandan|60607|Sandan|C|R5|KTH2
Kampong Thom|607|Santuk|60708|Tang Krasang|B|R5|KTM8
Kampong Thom|607|Santuk|60703|Kampong Thma|B|R5|KTM8
Kampong Thom|608|Stoung|60804|Kampong Chen Cheung|C|R5|KTH2
Kampong Thom|608|Stoung|60805|Kampong Chen Tboung|B|R5|KTH2
Kampong Thom|608|Stoung|60812|Samprouch|C|R5|KTH2
Kampong Thom|603|Stueng Saen|60306|Kampong Krabau|C|R5|KTH2
Kampong Thom|603|Stueng Saen|60302|Kampong Thum|C|R5|KTH2
Kampong Thom|609|Taing Kouk|60904|Triel|A|R5|KTM8
Kampong Thom|609|Taing Kouk|60905|Sou Young|B|R5|KTM8
Kampot|701|Angkor Chey|70108|Phnum Kong|B|R3|KTR4
Kampot|701|Angkor Chey|70111|Tani|C|R3|KTR4
Kampot|702|Banteay Meas|70213|Tuk Meas Khang Lech|B|R3|KTR4
Kampot|709|Bokor|70901|Boeng Tuk|C|R3|KPT2
Kampot|709|Bokor|70902|Kaoh Touch|B|R3|KPT2
Kampot|709|Bokor|70903|Preaek Tnoat|B|R3|KPT2
Kampot|703|Chhuk|70304|Chhuk|C|R3|CUK7
Kampot|703|Chhuk|70307|Krang Snay|C|R3|CUK7
Kampot|703|Chhuk|70312|Satv Pong|B|R3|CUK7
Kampot|704|Chum Kiri|70404|Srae Chaeng|B|R3|CUK7
Kampot|705|Dang Tong|70501|Damnak Sokram|E|R3|CUK7
Kampot|705|Dang Tong|70502|Dang Tong|C|R3|KPT2
Kampot|705|Dang Tong|70503|Khcheay Khang Cheung|F|R3|KPT2
Kampot|705|Dang Tong|70508|Totung|E|R3|CUK7
Kampot|705|Dang Tong|70510|L'ang|C|R3|KPT2
Kampot|706|Kampong Trach|70605|Kampong Trach Khang Kaeut|B|R3|KTR4
Kampot|706|Kampong Trach|70606|Kampong Trach Khang Lech|B|R3|KTR4
Kampot|706|Kampong Trach|70609|Ang Sophy|D|R3|KTR4
Kampot|706|Kampong Trach|70614|Ruessei Srok Khang Lech|A|R3|KTR4
Kampot|708|Kampot|70801|Kampong Kandal|A+|R3|KPT2
Kampot|708|Kampot|70803|Kampong Bay|A|R3|KPT2
Kampot|708|Kampot|70804|Andoung Khmer|A+|R3|KPT2
Kampot|707|Tuek Chhou|70702|Chum Kriel|C|R3|KPT2
Kampot|707|Tuek Chhou|70705|Kandaol|C|R3|KPT2
Kampot|707|Tuek Chhou|70712|Prey Khmum|C|R3|KPT2
Kampot|707|Tuek Chhou|70713|Prey Thnang|D|R3|KPT2
Kampot|707|Tuek Chhou|70717|Trapeang Pring|D|R3|KPT2
Kandal|813|Akreiy Ksatr|81303|Preaek Ampil|C|R1|PTM6
Kandal|813|Akreiy Ksatr|81307|Akreiy Ksatr|C|R1|PTM6
Kandal|813|Akreiy Ksatr|81309|Peam Oknha Ong|C|R1|PTM6
Kandal|808|Angk Snuol|80801|Baek Chan|A+|R1|CA7
Kandal|808|Angk Snuol|80804|Damnak Ampil|B|R1|CA7
Kandal|808|Angk Snuol|80807|Krang Mkak|C|R1|CA7
Kandal|808|Angk Snuol|80808|Lumhach|B|R1|CA7
Kandal|808|Angk Snuol|80811|Peuk|A|R1|CA7
Kandal|801|Kandal Stueng|80104|Boeng Khyang|D|R2|KDL1
Kandal|801|Kandal Stueng|80122|Siem Reab|E|R2|KDL1
Kandal|801|Kandal Stueng|80125|Tbaeng|D|R2|KDL1
Kandal|804|Kaoh Thum|80403|Kampong Kong|B|R2|KHT3
Kandal|804|Kaoh Thum|80405|Kaoh Thum Kha|C|R2|KHT3
Kandal|804|Kaoh Thum|80411|Preaek Thmei|A|R2|KHT3
Kandal|803|Khsach Kandal|80306|Preah Prasab|D|R1|PTM6
Kandal|803|Khsach Kandal|80310|Preaek Ta Meak|B|R1|PTM6
Kandal|803|Khsach Kandal|80311|Puk Ruessei|B|R1|PTM6
Kandal|803|Khsach Kandal|80318|Vihear Suork|A|R1|PTM6
Kandal|802|Kien Svay|80211|Samraong Thum|A|R2|KSV5
Kandal|802|Kien Svay|80201|Banteay Daek|A|R2|KSV5
Kandal|802|Kien Svay|80203|Dei Edth|A|R2|KSV5
Kandal|802|Kien Svay|80206|Kokir|A|R2|KSV5
Kandal|802|Kien Svay|80208|Phum Thum|A|R1|CA6
Kandal|805|Leuk Daek|80501|Kampong Phnum|C|R2|KSV5
Kandal|805|Leuk Daek|80502|K'am Samnar|E|R2|KHT3
Kandal|805|Leuk Daek|80506|Preaek Tonloab|B|R2|KSV5
Kandal|806|Lvea Aem|80606|Lvea Sar|F|R1|PTM6
Kandal|807|Mukh Kampul|80703|Preaek Anhchanh|A|R1|CA8
Kandal|807|Mukh Kampul|80704|Preaek Dambang|A|R1|CA8
Kandal|807|Mukh Kampul|80708|Roka Kong Ti Pir|D|R1|CA8
Kandal|807|Mukh Kampul|80710|Sambuor Meas|A|R1|CA8
Kandal|809|Ponhea Lueu|80903|Kampong Luong|B|R1|CA1
Kandal|809|Ponhea Lueu|80905|Kaoh Chen|B|R1|CA8
Kandal|809|Ponhea Lueu|80906|Phnum Bat|B|R1|CA1
Kandal|809|Ponhea Lueu|80914|Vihear Luong|A|R1|CA1
Kandal|812|Sampeou Poun|81201|Chheu Kmau|B|R2|KHT3
Kandal|812|Sampeou Poun|81202|Preaek Chrey|D|R2|KHT3
Kandal|812|Sampeou Poun|81203|Preaek Sdei|A|R2|KHT3
Kandal|812|Sampeou Poun|81205|Sampeou Poun|A+|R2|KHT3
Kandal|810|S'ang|81007|Preaek Ambel|A|R2|KDL1
Kandal|810|S'ang|81008|Preaek Koy|B|R2|KDL1
Kandal|810|S'ang|81015|Traeuy Sla|A|R2|KSV5
Kandal|811|Ta Khmau|81102|Prek Ruessey|C|R2|KDL1
Kandal|811|Ta Khmau|81103|Doeum Mien|B|R2|KDL1
Kandal|811|Ta Khmau|81104|Ta Khmao|A+|R2|KDL1
Kandal|811|Ta Khmau|81105|Prek Ho|B|R2|KDL1
Kandal|811|Ta Khmau|81106|Kampong Samnanh|C|R2|KDL1
Kandal|811|Ta Khmau|81107|Svay Rolum|A|R2|KDL1
Kandal|811|Ta Khmau|81110|Roka Khpos|B|R2|KDL1
Kep|2301|Damnak Chang'aeur|230103|Pong Tuek|C|R3|KTR4
Kep|2302|Kaeb|230201|Kaeb|B|R3|KTR4
Kep|2302|Kaeb|230202|Prey Thum|A|R3|KTR4
Koh Kong|901|Botum Sakor|90101|Andoung Tuek|D|R3|SRA5
Koh Kong|901|Botum Sakor|90104|Thma Sa|D|R3|SRA5
Koh Kong|904|Khemara Phoumin|90401|Smach Mean Chey|A+|R3|KKG3
Koh Kong|904|Khemara Phoumin|90402|Dang Tong|A|R3|KKG3
Koh Kong|904|Khemara Phoumin|90403|Stueng Veaeng|B|R3|KKG3
Koh Kong|902|Kiri Sakor|90201|Kaoh Sdach|D|R3|KKG3
Koh Kong|902|Kiri Sakor|90202|Phnhi Meas|F|R3|KKG3
Koh Kong|905|Mondol Seima|90501|Pak Khlang|A+|R3|KKG3
Koh Kong|906|Srae Ambel|90606|Srae Ambel|B|R3|SRA5
Koh Kong|906|Srae Ambel|90601|Boeng Preav|C|R3|SRA5
Kratie|1006|Chetr Borei|100601|Bos Leav|B|R7|KRT1
Kratie|1001|Chhloung|100101|Chhloung|C|R7|KRT1
Kratie|1002|Kracheh|100209|Kracheh|A|R7|KRT1
Kratie|1002|Kracheh|100210|Ou Ruessei|A+|R7|KRT1
Kratie|1003|Prek Prasab|100305|Preaek Prasab|A|R7|KRT1
Kratie|1004|Sambour|100408|Sandan|C|R7|KRT1
Kratie|1005|Snuol|100501|Khsuem|B|R7|SNL6
Kratie|1005|Snuol|100502|Pir Thnu|C|R7|SNL6
Kratie|1005|Snuol|100503|Snuol|A|R7|SNL6
Kratie|1005|Snuol|100504|Srae Char|A|R7|SNL6
Kratie|1005|Snuol|100505|Svay Chreah|A|R7|SNL6
Kratie|1005|Snuol|100506|Kronhoung Saen Chey|A|R7|KSA5
Mondulkiri|1101|Kaev Seima|110101|Chong Phlah|F|R7|MDK2
Mondulkiri|1101|Kaev Seima|110104|Srae Khtum|A|R7|KSA5
Mondulkiri|1102|Kaoh Nheaek|110206|Srae Sangkum|B|R7|MDK2
Mondulkiri|1104|Pech Chreada|110402|Pu Chrey|A|R7|MDK2
Mondulkiri|1104|Pech Chreada|110404|Bu Sra|B|R7|MDK2
Mondulkiri|1105|Saen Monourom|110503|Spean Mean Chey|F|R7|MDK2
Oddar Meanchey|2201|Anlong Veaeng|220101|Anlong Veaeng|A+|R8|AVG4
Oddar Meanchey|2201|Anlong Veaeng|220103|Trapeang Tav|C|R8|AVG4
Oddar Meanchey|2201|Anlong Veaeng|220104|Trapeang Prei|C|R8|AVG4
Oddar Meanchey|2201|Anlong Veaeng|220106|Lumtong|B|R8|AVG4
Oddar Meanchey|2202|Banteay Ampil|220201|Ampil|A|R8|SMR5
Oddar Meanchey|2202|Banteay Ampil|220202|Beng|A|R8|SMR5
Oddar Meanchey|2202|Banteay Ampil|220204|Kouk Mon|A+|R8|SMR5
Oddar Meanchey|2203|Chong Kal|220302|Chong Kal|B|R8|SMR5
Oddar Meanchey|2204|Samraong|220401|Bansay Reak|D|R8|SMR5
Oddar Meanchey|2204|Samraong|220403|Koun Kriel|A+|R8|AVG4
Oddar Meanchey|2204|Samraong|220404|Samraong|A+|R8|SMR5
Oddar Meanchey|2205|Trapeang Prasat|220506|Trapeang Prasat|A|R8|AVG4
Pailin|2401|Pailin|240101|Pailin|A|R4|PLN4
Pailin|2401|Pailin|240102|Ou Ta Vau|B|R4|PLN4
Pailin|2401|Pailin|240103|Tuol Lvea|C|R4|PLN4
Pailin|2402|Sala Krau|240203|Stueng Kach|A+|R4|PLN4
Phnom Penh|1213|Boeng Keng Kang|121303|Boeng Keng Kang Ti Bei|A|R1|CA2
Phnom Penh|1213|Boeng Keng Kang|121306|Tuol Svay Prey Ti Muoy|B|R1|CA2
Phnom Penh|1213|Boeng Keng Kang|121307|Tuol Svay Prey Ti Pir|B|R1|CA2
Phnom Penh|1201|Chamkar Mon|120101|Tonle Basak|A+|R1|CA2
Phnom Penh|1201|Chamkar Mon|120110|Tuol Tumpung Ti Muoy|A|R1|CA2
Phnom Penh|1201|Chamkar Mon|120111|Boeng Trabaek|B|R1|CA2
Phnom Penh|1201|Chamkar Mon|120112|Phsar Daeum Thkov|A|R1|CA2
Phnom Penh|1212|Chbar Ampov|121201|Chhbar Ampov Ti Muoy|C|R1|CA6
Phnom Penh|1212|Chbar Ampov|121202|Chbar Ampov Ti Pir|A|R1|CA6
Phnom Penh|1212|Chbar Ampov|121203|Nirouth|A+|R1|CA6
Phnom Penh|1212|Chbar Ampov|121204|Preaek Pra|A|R1|CA6
Phnom Penh|1212|Chbar Ampov|121205|Veal Sbov|A|R1|CA6
Phnom Penh|1212|Chbar Ampov|121206|Preaek Aeng|A|R1|CA6
Phnom Penh|1212|Chbar Ampov|121207|Kbal Kaoh|A+|R1|CA6
Phnom Penh|1212|Chbar Ampov|121208|Preaek Thmei|A+|R1|CA6
Phnom Penh|1210|Chraoy Chongvar|121001|Chrouy Changvar|A+|R1|CA8
Phnom Penh|1210|Chraoy Chongvar|121002|Preaek Lieb|A+|R1|CA8
Phnom Penh|1210|Chraoy Chongvar|121005|Bak Kaeng|B|R1|CA8
Phnom Penh|1205|Dangkao|120501|Dangkao|A+|R1|CA4
Phnom Penh|1205|Dangkao|120507|Pong Tuek|A|R1|CA4
Phnom Penh|1205|Dangkao|120508|Prey Veaeng|A|R1|CA4
Phnom Penh|1205|Dangkao|120510|Prey Sa|A+|R1|CA4
Phnom Penh|1205|Dangkao|120515|Cheung Aek|A|R1|CA4
Phnom Penh|1205|Dangkao|120517|Preaek Kampues|A|R2|KDL1
Phnom Penh|1205|Dangkao|120518|Roluos|C|R2|KDL1
Phnom Penh|1205|Dangkao|120519|Spean Thma|C|R2|KDL1
Phnom Penh|1202|Doun Penh|120210|Srah Chak|A|R1|CA5
Phnom Penh|1202|Doun Penh|120201|Phsar Thmei Ti Muoy|E|R1|CA2
Phnom Penh|1202|Doun Penh|120205|Phsar Kandal Ti Muoy|A|R1|CA2
Phnom Penh|1202|Doun Penh|120209|Phsar Chas|D|R1|CA2
Phnom Penh|1214|Kamboul|121401|Kamboul|A+|R1|CA7
Phnom Penh|1214|Kamboul|121402|Kantaok|A+|R1|CA7
Phnom Penh|1214|Kamboul|121404|Snaor|A|R1|CA7
Phnom Penh|1214|Kamboul|121405|Phleung Chheh Roteh|A|R1|CA4
Phnom Penh|1214|Kamboul|121406|Boeng Thum|A|R1|CA4
Phnom Penh|1214|Kamboul|121407|Prateah Lang|C|R1|CA4
Phnom Penh|1206|Mean Chey|120606|Chak Angrae Leu|A|R1|CA3
Phnom Penh|1206|Mean Chey|120607|Chak Angrae Kraom|A+|R1|CA3
Phnom Penh|1206|Mean Chey|120608|Stueng Mean chey 1|A+|R1|CA3
Phnom Penh|1206|Mean Chey|120609|Stueng Mean chey 2|A+|R1|CA3
Phnom Penh|1206|Mean Chey|120610|Stueng Mean chey 3|A+|R1|CA3
Phnom Penh|1206|Mean Chey|120611|Boeng Tumpun 1|A+|R1|CA3
Phnom Penh|1206|Mean Chey|120612|Boeng Tumpun 2|A+|R1|CA3
Phnom Penh|1211|Praek Pnov|121101|Preaek Phnov|A|R1|CA1
Phnom Penh|1211|Praek Pnov|121102|Ponhea Pon|A|R1|CA1
Phnom Penh|1211|Praek Pnov|121103|Samraong|A|R1|CA1
Phnom Penh|1211|Praek Pnov|121104|Kouk Roka|A+|R1|CA1
Phnom Penh|1211|Praek Pnov|121105|Ponsang|A+|R1|CA1
Phnom Penh|1203|Prampir Meakkakra|120307|Veal Vong|A+|R1|CA2
Phnom Penh|1209|Pur SenChey|120901|Trapeang Krasang|A+|R1|CA9
Phnom Penh|1209|Pur SenChey|120906|Samraong Kraom|A+|R1|CA9
Phnom Penh|1209|Pur SenChey|120914|Chaom Chau 1|A+|R1|CA4
Phnom Penh|1209|Pur SenChey|120915|Chaom Chau 2|A+|R1|CA4
Phnom Penh|1209|Pur SenChey|120916|Chaom Chau 3|A+|R1|CA4
Phnom Penh|1209|Pur SenChey|120917|Kakab 1|A+|R1|CA9
Phnom Penh|1209|Pur SenChey|120918|Kakab 2|A+|R1|CA9
Phnom Penh|1207|Russey Keo|120703|Svay Pak|B|R1|CA1
Phnom Penh|1207|Russey Keo|120704|Kilomaetr Lekh Prammuoy|A+|R1|CA1
Phnom Penh|1207|Russey Keo|120706|Ruessei Kaev|A+|R1|CA1
Phnom Penh|1207|Russey Keo|120711|Chrang Chamreh Ti Muoy|B|R1|CA1
Phnom Penh|1207|Russey Keo|120713|Tuol Sangkae 1|A+|R1|CA1
Phnom Penh|1207|Russey Keo|120714|Tuol Sangkae 2|A+|R1|CA1
Phnom Penh|1208|Saensokh|120801|Phnom Penh Thmei|A+|R1|CA5
Phnom Penh|1208|Saensokh|120802|Tuek Thla|A+|R1|CA5
Phnom Penh|1208|Saensokh|120803|Khmuonh|A+|R1|CA5
Phnom Penh|1208|Saensokh|120807|Krang Thnong|A|R1|CA5
Phnom Penh|1208|Saensokh|120808|Ou Baek K'am|A|R1|CA5
Phnom Penh|1208|Saensokh|120809|Kouk Khleang|A+|R1|CA5
Phnom Penh|1204|Tuol Kouk|120404|Tuek L'ak Ti Muoy|A|R1|CA5
Phnom Penh|1204|Tuol Kouk|120405|Tuek L'ak Ti Pir|C|R1|CA5
Phnom Penh|1204|Tuol Kouk|120406|Tuek L'ak Ti Bei|A|R1|CA5
Phnom Penh|1204|Tuol Kouk|120407|Boeng Kak Ti Muoy|A|R1|CA5
Phnom Penh|1204|Tuol Kouk|120408|Boeng Kak Ti Pir|A|R1|CA5
Phnom Penh|1204|Tuol Kouk|120410|Boeng Salang|A|R1|CA5
Preah Sihanouk|1804|Kampong Seila|180404|Stueng Chhay|F|R3|PNP6
Preah Sihanouk|1806|Kampong Soam|180601|Ream|A|R3|KSM1
Preah Sihanouk|1806|Kampong Soam|180602|Bet Trang|A|R3|KSM1
Preah Sihanouk|1806|Kampong Soam|180603|Ou Oknha Heng|A|R3|PNP6
Preah Sihanouk|1806|Kampong Soam|180604|Boeng Ta Prum|C|R3|PNP6
Preah Sihanouk|1806|Kampong Soam|180605|Ou Chrov|C|R3|PNP6
Preah Sihanouk|1801|Preah Sihanouk|180101|lek Muoy|A+|R3|KSM1
Preah Sihanouk|1801|Preah Sihanouk|180102|Pir|A+|R3|KSM1
Preah Sihanouk|1801|Preah Sihanouk|180103|Bei|A+|R3|KSM1
Preah Sihanouk|1801|Preah Sihanouk|180104|Buon|A+|R3|KSM1
Preah Sihanouk|1802|Prey Nob|180201|Andoung Thma|C|R3|PNP6
Preah Sihanouk|1802|Prey Nob|180204|Cheung Kou|B|R3|PNP6
Preah Sihanouk|1802|Prey Nob|180210|Samrong|D|R3|PNP6
Preah Sihanouk|1802|Prey Nob|180214|Veal Renh|A|R3|PNP6
Preah Sihanouk|1802|Prey Nob|180215|Ta Ney|E|R3|PNP6
Preah Sihanouk|1802|Prey Nob|180207|Prey Nob|C|R3|PNP6
Preah Sihanouk|1803|Stueng Hav|180302|Ou Treh|D|R3|PNP6
Preah Sihanouk|1803|Stueng Hav|180303|Tumnob Rolok|D|R3|PNP6
Preah Sihanouk|1803|Stueng Hav|180304|Kaev Phos|E|R3|PNP6
Preah Vihear|1302|Chhaeb|130201|Chhaeb Muoy|C|R8|PVH3
Preah Vihear|1302|Chhaeb|130208|Kampong Sralau Pir|F|R8|PVH3
Preah Vihear|1303|Choam Ksant|130301|Choam Ksant|B|R8|CKS1
Preah Vihear|1303|Choam Ksant|130307|Sror Aem|A|R8|CKS1
Preah Vihear|1304|Kuleaen|130401|Kuleaen Tboung|C|R8|PVH3
Preah Vihear|1304|Kuleaen|130406|Srayang|A|R8|PVH3
Preah Vihear|1308|Preah Vihear|130801|Kampong Pranak|A|R8|PVH3
Preah Vihear|1308|Preah Vihear|130802|Pal Hal|A|R8|PVH3
Preah Vihear|1305|Rovieng|130501|Robieb|D|R8|PVH3
Preah Vihear|1305|Rovieng|130512|Romoneiy|B|R8|PVH3
Preah Vihear|1306|Sangkum Thmei|130601|Chamraeun|D|R8|PVH3
Prey Veng|1402|Kamchay Mear|140203|Kranhung|A|R2|SVA7
Prey Veng|1402|Kamchay Mear|140204|Krabau|B|R2|SVA7
Prey Veng|1402|Kamchay Mear|140206|Smaong Khang Cheung|A|R2|SVA7
Prey Veng|1403|Kampong Trabaek|140309|Prasat|A|R2|KTB1
Prey Veng|1404|Kanhchriech|140402|Kanhchriech|D|R6|TKM2
Prey Veng|1404|Kanhchriech|140407|Thma Pun|D|R6|TKM2
Prey Veng|1405|Me Sang|140502|Chres|B|R2|KTB1
Prey Veng|1405|Me Sang|140503|Chi Phoch|A|R2|KTB1
Prey Veng|1405|Me Sang|140508|Trapeang Srae|B|R2|KTB1
Prey Veng|1408|Pea Reang|140801|Kampong Popil|B|R1|PTM6
Prey Veng|1408|Pea Reang|140807|Prey Pnov|A|R2|SVA7
Prey Veng|1408|Pea Reang|140809|Prey Sralet|B|R1|PTM6
Prey Veng|1408|Pea Reang|140810|Reab|C|R1|PTM6
Prey Veng|1408|Pea Reang|140811|Roka|B|R1|PTM6
Prey Veng|1407|Peam Ro|140706|Preaek Khsay Ka|D|R2|PMR5
Prey Veng|1407|Peam Ro|140707|Preaek Khsay Kha|A|R2|PMR5
Prey Veng|1409|Preah Sdach|140901|Angkor Reach|A|R2|KTB1
Prey Veng|1410|Prey Veng|141003|Kampong Leav|A|R2|SVA7
Prey Veng|1412|Sithor Kandal|141207|Preaek Changkran|E|R6|TKM2
Prey Veng|1413|Svay Antor|141303|Chrey|B|R2|SVA7
Prey Veng|1413|Svay Antor|141310|Svay Antor|A+|R2|SVA7
Pursat|1501|Bakan|150102|Boeng Khnar|A|R4|MRS5
Pursat|1501|Bakan|150105|Ou Ta Paong|B|R4|MRS5
Pursat|1501|Bakan|150110|Trapeang chorng|A|R4|MRS5
Pursat|1503|Krakor|150301|Anlong Tnaot|B|R4|PUS5
Pursat|1503|Krakor|150303|Boeng Kantuot|D|R4|PUS5
Pursat|1503|Krakor|150304|Chheu Tom|B|R4|PUS5
Pursat|1503|Krakor|150307|Kbal Trach|B|R4|PUS5
Pursat|1504|Phnum Kravanh|150402|Leach|B|R4|VVG1
Pursat|1504|Phnum Kravanh|150405|Rokat|E|R4|VVG1
Pursat|1504|Phnum Kravanh|150407|Samraong|A|R4|VVG1
Pursat|1505|Pursat|150503|Lolok Sa|B|R4|PUS5
Pursat|1505|Pursat|150504|Phteah Prey|A+|R4|PUS5
Pursat|1505|Pursat|150507|Svay At|F|R4|PUS5
Pursat|1507|Ta Lou Senchey|150701|Ta Lou|A|R4|VVG1
Pursat|1507|Ta Lou Senchey|150702|Phteah Rung|A|R4|VVG1
Pursat|1506|Veal Veaeng|150604|Pramaoy|A+|R4|VVG1
Ratanak Kiri|1601|Andoung Meas|160101|Malik|C|R7|BKE7
Ratanak Kiri|1602|Ban Lung|160202|Labansiek|A+|R7|RTK4
Ratanak Kiri|1602|Ban Lung|160204|Boeng Kansaeng|A|R7|RTK4
Ratanak Kiri|1603|Bar Kaev|160303|La Minh|B|R7|BKE7
Ratanak Kiri|1604|Koun Mom|160402|Srae Angkrorng|E|R7|RTK4
Ratanak Kiri|1604|Koun Mom|160405|Trapeang Chres|B|R7|RTK4
Ratanak Kiri|1605|Lumphat|160501|Chey Otdam|D|R7|RTK4
Ratanak Kiri|1606|Ou Chum|160605|Ou Chum|B|R7|RTK4
Ratanak Kiri|1608|Ta Veaeng|160801|Ta Veaeng Leu|D|R7|RTK4
Ratanak Kiri|1609|Veun Sai|160901|Pong|E|R7|RTK4
Siemreap|1701|Angkor Chum|170101|Char Chhuk|B|R5|PUK7
Siemreap|1704|Chi Kraeng|170403|Kampong Kdei|A|R5|CHK6
Siemreap|1706|Kralanh|170603|Kralanh|C|R5|PUK7
Siemreap|1709|Prasat Bakong|170906|Kandaek|A+|R5|SRP1
Siemreap|1709|Prasat Bakong|170908|Roluos|C|R5|SRP1
Siemreap|1707|Puok|170701|Sasar Sdam|A|R5|PUK7
Siemreap|1707|Puok|170707|Lvea|C|R5|PUK7
Siemreap|1707|Puok|170710|Puok|A|R5|PUK7
Siemreap|1715|Run Ta Aek Techo Sen|171501|Run Ta Aek|C|R5|SRP1
Siemreap|1710|Siem Reap|171013|Tuek Vil|A|R5|SRP1
Siemreap|1710|Siem Reap|171001|Sla Kram|A+|R5|SRP1
Siemreap|1710|Siem Reap|171002|Svay Dankum|A+|R5|SRP1
Siemreap|1710|Siem Reap|171003|Kok Chak|A+|R5|SRP1
Siemreap|1710|Siem Reap|171004|Sala Kamreuk|A+|R5|SRP1
Siemreap|1710|Siem Reap|171006|Chreav|A+|R5|SRP1
Siemreap|1710|Siem Reap|171009|Siem Reab|A+|R5|SRP1
Siemreap|1711|Soutr Nikom|171102|Dam Daek|A|R5|CHK6
Siemreap|1712|Srei Snam|171201|Chrouy Neang Nguon|A|R5|PUK7
Siemreap|1713|Svay Leu|171304|Svay Leu|B|R5|CHK6
Siemreap|1714|Varin|171403|Srae Nouy|A|R5|SRP1
Stung Treng|1901|Sesan|190102|Kbal Romeas|C|R7|STR3
Stung Treng|1903|Siem Pang|190302|Sekong|C|R7|STR3
Stung Treng|1904|Stueng Traeng|190401|Stueng Traeng|A+|R7|STR3
Stung Treng|1904|Stueng Traeng|190402|Srah Ruessei|E|R7|STR3
Stung Treng|1905|Thala Barivat|190511|Thala Barivat|D|R7|STR3
Svay Rieng|2008|Bavet|200801|Bati|D|R2|CPH2
Svay Rieng|2008|Bavet|200802|Bavet|A+|R2|CPH2
Svay Rieng|2008|Bavet|200803|Chrak Mtes|C|R2|CPH2
Svay Rieng|2008|Bavet|200805|Prey Angkunh|A|R2|CPH2
Svay Rieng|2001|Chantrea|200105|Me Sar Thngak|D|R2|CPH2
Svay Rieng|2001|Chantrea|200109|Samraong|D|R2|CPH2
Svay Rieng|2002|Kampong Rou|200202|Nhor|C|R2|CPH2
Svay Rieng|2002|Kampong Rou|200203|Khsaetr|C|R2|CPH2
Svay Rieng|2002|Kampong Rou|200209|Svay Ta Yean|B|R2|CPH2
Svay Rieng|2004|Romeas Haek|200408|Kampong Trach|B|R2|SVR4
Svay Rieng|2003|Rumduol|200303|Kampong Chak|D|R2|SVR4
Svay Rieng|2005|Svay Chrum|200508|Doun Sa|D|R2|SVR4
Svay Rieng|2005|Svay Chrum|200510|Kraol Kou|B|R2|SVR4
Svay Rieng|2006|Svay Rieng|200601|Svay Rieng|A+|R2|SVR4
Svay Rieng|2006|Svay Rieng|200605|Chek|B|R2|SVR4
Svay Rieng|2006|Svay Rieng|200606|Svay Toea|E|R2|SVR4
Svay Rieng|2006|Svay Rieng|200607|Sangkhoar|C|R2|SVR4
Svay Rieng|2007|Svay Teab|200703|Kandieng Reay|B|R2|CPH2
Takeo|2101|Angkor Borei|210101|Angkor Borei|B|R2|PKB4
Takeo|2102|Bati|210206|Krang Leav|B|R2|BTI6
Takeo|2102|Bati|210211|Sour Phi|B|R2|BTI6
Takeo|2102|Bati|210201|Chambak|B|R2|PKB4
Takeo|2102|Bati|210204|Kandoeng|B|R2|BTI6
Takeo|2102|Bati|210210|Pot Sar|C|R2|BTI6
Takeo|2102|Bati|210215|Trapeang Sab|A|R2|BTI6
Takeo|2108|Doun Kaev|210802|Roka Knong|A|R2|TAK2
Takeo|2108|Doun Kaev|210803|Roka Krau|A+|R2|TAK2
Takeo|2104|Kiri Vong|210402|Preah Bat Choan Chum|A|R2|KRV5
Takeo|2104|Kiri Vong|210409|Prey Rumdeng|C|R2|KRV5
Takeo|2106|Prey Kabbas|210603|Champa|D|R2|PKB4
Takeo|2106|Prey Kabbas|210610|Prey Lvea|C|R2|PKB4
Takeo|2106|Prey Kabbas|210613|Tang Yab|C|R2|PKB4
Takeo|2107|Samraong|210706|Lumchang|D|R2|TAK2
Takeo|2107|Samraong|210707|Rovieng|A|R2|PKB4
Takeo|2109|Tram Kak|210901|Angk Ta Saom|A|R2|TAK2
Takeo|2109|Tram Kak|210903|Kus|B|R2|TAK2
Takeo|2109|Tram Kak|210904|Leay Bour|A|R2|TAK2
Takeo|2109|Tram Kak|210906|Ou Saray|B|R2|TAK2
Takeo|2109|Tram Kak|210908|Otdam Soriya|C|R2|TAK2
Takeo|2109|Tram Kak|210912|Ta Phem|B|R2|TAK2
Takeo|2109|Tram Kak|210913|Tram Kak|B|R2|TAK2
Takeo|2109|Tram Kak|210914|Trapeang Thum Khang Cheung|D|R2|TAK2
Takeo|2109|Tram Kak|210915|Trapeang Thum Khang Tboung|D|R2|TAK2
Takeo|2110|Treang|211005|Prambei Mum|C|R2|KRV5
Tboung Khmum|2503|Memot|250305|Dar|A|R6|MMT3
Tboung Khmum|2503|Memot|250309|Memot|A|R6|MMT3
Tboung Khmum|2503|Memot|250313|Tramung|B|R6|MMT3
Tboung Khmum|2504|Ou Reang Ov|250401|Ampil Ta Pok|B|R6|TKM2
Tboung Khmum|2504|Ou Reang Ov|250404|Kong Chey|A|R6|TKM2
Tboung Khmum|2505|Ponhea Kraek|250503|Kandaol Chrum|A|R6|MMT3
Tboung Khmum|2505|Ponhea Kraek|250505|Kraek|A+|R6|MMT3
Tboung Khmum|2505|Ponhea Kraek|250507|Trapeang Phlong|A|R6|MMT3
Tboung Khmum|2506|Suong|250601|Suong|A+|R6|TKM2
Tboung Khmum|2507|Tboung Khmum|250706|Chob|A|R6|TKM2
Tboung Khmum|2507|Tboung Khmum|250711|Roka Po Pram|A+|R6|TKM2
Tboung Khmum|2507|Tboung Khmum|250712|Sralab|A|R6|TKM2"""

# SA New Convert Position: (Region, Dealer, Employee ID, Full Name, Current Position, New Convert SA)
RAW_SA_ROLES = """R1|CA1|90018977|ENG Sovandaro|Sales Assistant Leader|SA Critical Location
R1|CA1|90019674|YEIN Keomonyrasmey|Sales Assistant|SA Critical Location
R1|CA1|90019951|NOEUN Sokchan|Sales Assistant|SA Critical Location
R1|CA1|90027405|Y Chantra|Sales Assistant|SA Water
R1|CA1|90027477|TORN Panha|Sales Assistant|SA Water
R1|CA1|90028543|NY Salam|Sales Assistant|SA Water
R1|CA2|90019584|KEO Punleu|Sales Commando|Sales Commando
R1|CA2|90019803|CHHORN Soktingnang|Sales Assistant Leader|SA Critical Location
R1|CA2|90020064|SOT Tara|Sales Commando|Sales Commando
R1|CA2|90020635|ENG Titi|Sales Assistant|SA Critical Location
R1|CA2|90024408|CHHIEN Vanchhuy|SA Specialist Outlets|SA Critical Location
R1|CA2|90024910|PHON Phannat|Sales Assistant|SA Water
R1|CA2|90025288|CHORN Chiva|Sales Assistant|SA Water
R1|CA2|90025289|THOU Chanreaksmey|Sales Assistant|SA Critical Location
R1|CA2|90027587|HUY Bunchhoeun|Sales Assistant|SA Water
R1|CA2|90027758|CHOEUN Chettra|Sales Assistant|SA Water
R1|CA3|90019952|SOM Kanalvirakboth|Sales Assistant|SA Water
R1|CA3|90022299|ROUS Phirun|Sales Assistant|SA Critical Location
R1|CA3|90026571|KOL Sampornsovanndara|Sales Assistant|SA Critical Location
R1|CA3|90026944|MANG Sokeng|Sales Assistant|SA Water
R1|CA3|90027585|PHAL Sothy|Sales Assistant|SA Critical Location
R1|CA3|90028698|NORNG Narong|Sales Assistant|SA Water
R1|CA4|90018976|BOEUN Phally|Sales Assistant Leader|SA Critical Location
R1|CA4|90019581|SEANG Nalik|SA Specialist Outlets|SA Critical Location
R1|CA4|90022407|SEY Sopheak|Sales Assistant|SA Critical Location
R1|CA4|90027218|LEUNG Hai|Sales Assistant|SA Water
R1|CA4|90027760|SRIN Vannak|Sales Assistant|SA Water
R1|CA4|90028700|HAV Menghong|Sales Assistant|SA Water
R1|CA4|90028948|SUN Rita|Sales Assistant|SA Water
R1|CA5|90019247|TIN Koemsreang|Sales Commando|Sales Commando
R1|CA5|90019359|KEAN Rotha|Sales Assistant Leader|SA Critical Location
R1|CA5|90021476|KRY Bunthy|Sales Commando|Sales Commando
R1|CA5|90023897|LY Menghong|Sales Assistant|SA Water
R1|CA5|90023902|YON Chanrong|Sales Assistant|SA Critical Location
R1|CA5|90024407|HUN Dina|Sales Assistant|SA Critical Location
R1|CA5|90024504|MON Panha|Sales Assistant|SA Water
R1|CA5|90026072|THORN Rady|Sales Assistant|SA Water
R1|CA5|90028420|ROS Darasatya|Sales Assistant|SA Critical Location
R1|CA5|90028549|BOUR Khavy|Sales Assistant|SA Water
R1|CA6|90020063|SOK Yeakleang|Sales Assistant Leader|SA Critical Location
R1|CA6|90023636|ORNSOKUN Pichet|Sales Assistant|SA Critical Location
R1|CA6|90025715|HEAP Senghav|Sales Assistant|SA Water
R1|CA6|90026943|REOUNG Rano|Sales Assistant(Spp WS)|SA Critical Location
R1|CA6|90027406|RIN Sokchea|Sales Assistant|SA Water
R1|CA6|90028702|PHEAN Bondith|Sales Assistant|SA Water
R1|CA6|90028766|LENG Bunna|Sales Assistant|SA Water
R1|CA7|90019586|SUN Sararith|Sales Assistant(Spp WS)|SA Critical Location
R1|CA7|90026036|THY Punieupich|Sales Assistant|SA Water
R1|CA7|90027220|KORB Sothea|Sales Assistant|SA Critical Location
R1|CA7|90027221|CHHIV Sivfan|Sales Assistant|SA Critical Location
R1|CA7|90027745|SEA Sambat|Sales Assistant|SA Water
R1|CA7|90028405|LEANG Kimhont|Sales Assistant|SA Water
R1|CA7|90028699|NEM Seyha|Sales Assistant|SA Water
R1|CA8|90013159|HENG Reaksmey|Sales Assistant Leader|SA Critical Location
R1|CA8|90024570|THONG Khav|Sales Assistant|SA Critical Location
R1|CA8|90024914|VOEUN Chhorvorn|Sales Assistant(Spp WS)|SA Critical Location
R1|CA8|90025716|Ra Daly|Sales Assistant|SA Water
R1|CA8|90027408|VETH Kosal|Sales Assistant|SA Water
R1|CA8|90028701|BROS Mengheang|Sales Assistant|SA Water
R1|CA9|90019432|CHOU Soklim|Sales Assistant|SA Critical Location
R1|CA9|90021157|LOEUM Lim|Sales Assistant|SA Critical Location
R1|CA9|90023506|THENG Virak|Sales Assistant|SA Critical Location
R1|CA9|90024566|KONG Dara Sakol|Sales Assistant|SA Water
R1|CA9|90026543|YEN Sokkhe|Sales Assistant(Spp WS)|SA Critical Location
R1|CA9|90027409|PAV Rady|Sales Assistant|SA Critical Location
R1|CA9|90028423|CHHUN Pedor|Sales Assistant|SA Water
R1|CA9|90028949|SORN Mengheng|Sales Assistant|SA Water
R1|PTM6|90019934|CHES Champun|Sales Assistant|SA Critical Location
R1|PTM6|90021351|UCH Sovannara|Sales Assistant(Spp WS)|SA Critical Location
R1|PTM6|90024133|SEN Borann|Sales Assistant|SA Critical Location
R1|PTM6|90024185|HOK Sokheng|Sales Assistant|SA Water
R1|PTM6|90025166|SEAN China|Sales Assistant|SA Water
R1|PTM6|90027756|ANG Sokay|Sales Assistant|SA Water
R2|BTI6|90019046|MOEU Sam Oun|Sales Assistant|SA Critical Location
R2|BTI6|90020107|SRORN Sovanborey|Sales Assistant|SA Water
R2|BTI6|90027770|CHHAN Titpanha|Sales Assistant|SA Critical Location
R2|CPH2|90018963|CHHUN Chhy|Sales Assistant|SA Critical Location
R2|CPH2|90026549|Roen Theara|Sales Assistant|SA Water
R2|KDL1|90018513|THOEURN Phadun|Sales Assistant|SA Critical Location
R2|KDL1|90012573|YAN Narath|Sales Assistant|SA Critical Location
R2|KDL1|90022177|THEN BUNTHAT|Sales Assistant|SA Water
R2|KDL1|90024670|YEAN Dane|Sales Assistant|SA Water
R2|KDL1|90025291|TON Vichet|Sales Assistant|SA Critical Location
R2|KHT3|90021512|KONG Sa|Sales Assistant|SA Critical Location
R2|KHT3|90023509|RY Rithyrath|Sales Assistant|SA Critical Location
R2|KHT3|90024189|KENG Chhenghong|Sales Assistant|SA Water
R2|KHT3|90026336|THENG Kimsour|Sales Assistant|SA Critical Location
R2|KRV5|90013574|KONG Chan|Sales Assistant|SA Critical Location
R2|KRV5|90025167|THOEURN Sokmony|Sales Assistant|SA Water
R2|KSV5|90019523|HIM Seyha|Sales Assistant|SA Critical Location
R2|KSV5|90020302|RIN Saroth|Sales Assistant|SA Critical Location
R2|KSV5|90026564|POV Lyseng|Sales Assistant|SA Water
R2|KTB1|90020268|SAVOEUN Chetra|Sales Assistant|SA Water
R2|KTB1|90020303|MEY Nalik|Sales Assistant|SA Critical Location
R2|KTB1|90027483|KHORN Rasan|Sales Assistant|SA Critical Location
R2|PKB4|90018819|PRAK Menghak|Sales Assistant|SA Critical Location
R2|PKB4|90024187|KRY Samnang|Sales Assistant|SA Water
R2|PMR5|90019048|TOUCH Saron|Sales Assistant|SA Critical Location
R2|PMR5|90021882|EOL Phearun|Sales Assistant|SA Water
R2|SVA7|90018120|AT Samnang|Sales Assistant|SA Water
R2|SVA7|90023176|PHORN Phen|Sales Assistant|SA Critical Location
R2|SVA7|90024744|DY Chanty|Sales Assistant|SA Critical Location
R2|SVA7|90028950|HORN Senghor|Sales Assistant|SA Water
R2|SVR4|90018121|SEM Huon|Sales Assistant|SA Critical Location
R2|SVR4|90024038|SOM Visal|Sales Assistant|SA Water
R2|SVR4|90025292|PHORN David|Sales Assistant|SA Critical Location
R2|SVR4|90028767|KEO Punlork|Sales Assistant|SA Water
R2|TAK2|90026945|SOTRA Sotheara|Sales Assistant|SA Critical Location
R2|TAK2|90028768|TEM Vireak|Sales Assistant|SA Water
R3|CUK7|90019677|NEAK Veasna|Sales Assistant|SA Critical Location
R3|CUK7|90021023|TRY Touch|Sales Assistant|SA Water
R3|CUK7|90021518|YORN Phearith|Sales Assistant|SA Critical Location
R3|KKG3|90025507|MATH Rorzivy|Sales Assistant|SA Critical Location
R3|KKG3|90028951|LI Dulhakim|Sales Assistant|SA Water
R3|KPS7|90028551|DUY Chamnan|Sales Assistant|SA Water
R3|KPS7|90028770|PHIM Theara|Sales Assistant|SA Critical Location
R3|KPT2|90019102|CHENG Rottna|Sales Assistant|SA Critical Location
R3|KPT2|90021513|MEAS Thai|Sales Commando|Sales Commando
R3|KPT2|90023903|YIM Chansna|Sales Assistant|SA Water
R3|KPT2|90025293|SY Sangha|Sales Assistant|SA Critical Location
R3|KPT2|90026074|LONG Sopheak|Sales Assistant|SA Water
R3|KPT2|90027487|SOS Samnang|Sales Assistant|SA Water
R3|KSM1|90026778|HUM Chetra|Sales Commando|Sales Commando
R3|KSM1|90027417|SIENG Veha|Sales Assistant|SA Critical Location
R3|KSM1|90027990|ROEUN Channath|Sales Assistant|SA Critical Location
R3|KSM1|90027992|OUEN Samnang|Sales Assistant|SA Water
R3|KSM1|90028177|MERL Sopheanith|Sales Assistant|SA Critical Location
R3|KSM1|90028425|MAP Sokmean|Sales Assistant|SA Water
R3|KSP3|90014759|SEM Sarith|Sales Assistant|SA Water
R3|KSP3|90018965|UK Bunthorng|Sales Assistant|SA Critical Location
R3|KSP3|90027741|CHEY Ravy|Sales Assistant|SA Water
R3|KSP3|90028769|SUN Buntheang|Sales Assistant|SA Critical Location
R3|KTR4|90018730|SEANG Yien|Sales Assistant|SA Critical Location
R3|KTR4|90022646|RATH ROTHANAK|Sales Assistant|SA Critical Location
R3|KTR4|90024510|SOK Chea|Sales Commando|Sales Commando
R3|KTR4|90024511|UN Sopheap|Sales Assistant|SA Water
R3|KTR4|90026644|SOPHON Sotheasereyvathnak|Sales Assistant|SA Water
R3|KTR4|90027489|DOL Veasna|Sales Assistant|SA Critical Location
R3|PNP6|90026216|HUN Makara|Sales Assistant|SA Water
R3|PNP6|90027591|EL Huysen|Sales Assistant|SA Critical Location
R3|SRA5|90023295|LUCH Chheav|Sales Assistant|SA Water
R3|SRA5|90027488|ORN Panha|Sales Assistant|SA Critical Location
R3|TPG2|90027769|VETH Soknov|Sales Assistant|SA Critical Location
R3|TPG2|90028552|UN Tang Eang|Sales Assistant|SA Critical Location
R4|BTB1|90019103|LIM Aknik|Sales Assistant|SA Critical Location
R4|BTB1|90019608|MOEURN Chikmeng|Sales Assistant|SA Critical Location
R4|BTB1|90023922|PHANG Mean|Sales Assistant|SA Water
R4|BTB1|90026781|KEO Anusey|Sales Assistant|SA Water
R4|BTB1|90026780|KHOEURN Vit|Sales Assistant|SA Water
R4|BTB1|90028953|SAT Hengrattana|Sales Assistant|SA Water
R4|BVL6|90019053|MEAS Saheng|Sales Assistant|SA Critical Location
R4|BVL6|90019799|BUOY Lichuoy|Sales Assistant|SA Water
R4|BVL6|90019796|VORT Veasna|Sales Assistant|SA Water
R4|BVL6|90026037|CHHOM Ratha|Sales Assistant|SA Critical Location
R4|KCG4|90012834|NOUN Sokry|Sales Assistant|SA Water
R4|KCG4|90026645|LOT Phanna|Sales Assistant|SA Critical Location
R4|KTL6|90019455|RY Ro|Sales Assistant|SA Water
R4|KTL6|90019457|THY Theara|Sales Assistant|SA Water
R4|MRS5|90023900|VAN Chivorn|Sales Assistant|SA Water
R4|MRS5|90027743|PHAL Lyhuor|Sales Assistant|SA Critical Location
R4|MRS5|90027956|RANN Reaksa|Sales Assistant|SA Critical Location
R4|PLN4|90019434|YIN Saroeun|Sales Assistant|SA Water
R4|PLN4|90019937|MINH Deab|Sales Assistant|SA Critical Location
R4|PLN4|90020206|THORN Net|Sales Assistant|SA Water
R4|PLN4|90020205|BAN Mao|Sales Assistant|SA Critical Location
R4|PUS5|90025294|CHAN Chitra|Sales Assistant|SA Water
R4|PUS5|90026947|LY Vitin|Sales Assistant|SA Water
R4|PUS5|90027226|SAK Sophy|Sales Assistant|SA Critical Location
R4|PUS5|90027592|PHENG Veasna|Sales Assistant|SA Critical Location
R4|VVG1|90027419|DY Naroth|Sales Assistant|SA Critical Location
R5|BMC2|90018642|MOEUN Kemrin|Sales Assistant|SA Water
R5|BMC2|90019603|MAI Sopich|Sales Assistant|SA Water
R5|BMC2|90021655|SAMETH Sakthor|Sales Assistant|SA Critical Location
R5|BMC2|90025876|DORS Darith|Sales Assistant|SA Water
R5|BMC2|90026782|PROEUNG Reaksmoeu|Sales Assistant|SA Water
R5|BMC2|90027421|CHHEAN May|Sales Assistant|SA Critical Location
R5|CHK6|90019086|TEM Sith|Sales Assistant|SA Critical Location
R5|CHK6|90019973|CHOAN Pheak|Sales Assistant|SA Critical Location
R5|CHK6|90025296|ROUEN Seyla|Sales Assistant|SA Water
R5|KRG7|90023521|KIM Kamsan|Sales Assistant|SA Critical Location
R5|KTH2|90019081|THEUN Tnim|Sales Assistant|SA Critical Location
R5|KTH2|90019610|HONG Seanglot|Sales Assistant|SA Water
R5|KTH2|90026646|HE Rotana|Sales Assistant|SA Critical Location
R5|KTH2|90026948|HENG Tonghy|Sales Assistant|SA Water
R5|KTH2|90028130|HOK Bunchhai|Sales Assistant|SA Water
R5|KTM8|90018430|PICH Puthirathana|Sales Assistant|SA Critical Location
R5|KTM8|90025295|MOUT Ratana|Sales Assistant|SA Water
R5|PPR8|90025678|THO Chhaiyen|Sales Assistant|SA Critical Location
R5|PPR8|90026777|SOUNG Sokly|Sales Assistant|SA Water
R5|PPT3|90019931|RUN Sitha|Sales Assistant|SA Critical Location
R5|PPT3|90020116|SEUN Chansy|Sales Assistant|SA Water
R5|PPT3|90026075|SOM Den|Sales Assistant|SA Water
R5|PPT3|90027224|RIENG Chet|Sales Assistant|SA Water
R5|PPT3|90027225|NGA Hea|Sales Assistant|SA Critical Location
R5|PUK7|90025703|HUN Sambou|Sales Assistant|SA Water
R5|PUK7|90028132|TOR Amatak|Sales Assistant|SA Critical Location
R5|SRP1|90019104|LEAP Chhuyhong|Sales Assistant|SA Critical Location
R5|SRP1|90019613|LORM Loeuy|Sales Commando|Sales Commando
R5|SRP1|90019611|RA Daro|Sales Assistant Leader|SA Critical Location
R5|SRP1|90020677|MOTH Bunlee|Sales Assistant|SA Critical Location
R5|SRP1|90024138|CHHORM Vichea|Sales Assistant|SA Water
R5|SRP1|90026077|HUO Menghorng|Sales Assistant|SA Water
R5|SRP1|90026078|NENG Thearen|Sales Assistant|SA Water
R5|SRP1|90026647|OUUN Makara|Sales Commando|Sales Commando
R5|SRP1|90026783|YOEUN Leangminh|Sales Assistant|SA Critical Location
R5|SRP1|90026949|VANG Sopheak|Sales Assistant|SA Critical Location
R6|BTY8|90006842|RUOS Rith|Sales Assistant|SA Critical Location
R6|BTY8|90019525|PRING Sokim|Sales Assistant|SA Water
R6|BTY8|90023917|YE Sopheap|Sales Assistant|SA Critical Location
R6|KCM1|90024921|RATHA Virakbot|Sales Assistant|SA Water
R6|KCM1|90027757|YOY David|Sales Assistant|SA Critical Location
R6|KCM1|90027759|KHIM Senghour|Sales Assistant|SA Critical Location
R6|KCM1|90028954|CHHAY Hakseng|Sales Assistant|SA Water
R6|MMT3|90023182|THIN Sokcheat|Sales Assistant|SA Critical Location
R6|MMT3|90025720|CHHEANG Brang|Sales Assistant|SA Water
R6|MMT3|90028545|SOK Pisith|Sales Assistant|SA Critical Location
R6|STT4|90018432|PHAK Sophat|Sales Assistant|SA Critical Location
R6|STT4|90019105|NENG Ronouch|Sales Assistant|SA Water
R6|TKM2|90025504|In Sinan|Sales Assistant|SA Critical Location
R6|TKM2|90025679|CHHAIVAT Vengseang|Sales Assistant|SA Critical Location
R6|TKM2|90027964|SET Chen|Sales Assistant|SA Water
R6|TKM2|90028705|SAN Kosal|Sales Assistant|SA Water
R7|BKE7|90019087|CHAUM Chivy|Sales Assistant|SA Water
R7|BKE7|90019088|ROCHOM They|Sales Assistant|SA Water
R7|KRT1|90018431|SENG Tina|Sales Assistant|SA Critical Location
R7|KRT1|90019109|PRUM Phearith|Sales Assistant|SA Critical Location
R7|KRT1|90025681|HAS Piseth|Sales Assistant|SA Water
R7|KRT1|90028546|CHEN Piseth|Sales Assistant|SA Water
R7|KSA5|90027593|PHEAK Silon|Sales Assistant|SA Water
R7|MDK2|90019461|TIEN Thoeng|Sales Assistant|SA Water
R7|MDK2|90019524|SARETH Koemchean|Sales Assistant|SA Water
R7|RTK4|90024924|LORM Simorn|Sales Assistant|SA Critical Location
R7|RTK4|90028133|NUT Sis|Sales Assistant|SA Water
R7|SNL6|90024571|PHENG Davith|Sales Assistant|SA Water
R7|SNL6|90027761|KOEM Panha|Sales Assistant|SA Critical Location
R7|STR3|90018968|KHOEURN Khann|Sales Assistant|SA Critical Location
R7|STR3|90020129|TUN Naitry|Sales Assistant|SA Critical Location
R7|STR3|90028134|VA Chanbora|Sales Assistant|SA Water
R8|AVG4|90019609|HENG Nhen|Sales Assistant|SA Water
R8|AVG4|90019972|PHAN Makara|Sales Assistant|SA Water
R8|CKS1|90018967|KIM Somnang|Sales Assistant|SA Critical Location
R8|PVH3|90019079|OUK Sothy|Sales Assistant|SA Water
R8|PVH3|90025682|SUN Tola|Sales Assistant|SA Critical Location
R8|PVH3|90028426|PORN Bunlong|Sales Assistant|SA Critical Location
R8|SMR5|90026966|HORN Sokra|Sales Assistant|SA Water
R8|SMR5|90028706|SORN Viva|Sales Assistant|SA Critical Location"""


def main():
    communes = []
    by_code = {}
    for ln in RAW_516.strip().splitlines():
        prov, dcode, dist, ccode, comm, grade, reg, dlr = [x.strip() for x in ln.split("|")]
        cc = ccode.zfill(6)
        item = {
            "code": cc,
            "province": prov,
            "district": dist,
            "commune": comm,
            "grade": grade,
            "region": reg.upper(),
            "dealer": dlr.upper(),
        }
        communes.append(item)
        by_code[cc] = item

    sa_roles = {}
    crit_count = 0
    for ln in RAW_SA_ROLES.strip().splitlines():
        reg, dlr, eid, name, cur_pos, new_pos = [x.strip() for x in ln.split("|")]
        sa_roles[eid] = {
            "region": reg.upper(),
            "dealer": dlr.upper(),
            "name": name,
            "cur": cur_pos,
            "role": new_pos,
            "crit": new_pos == "SA Critical Location",
        }
        if new_pos == "SA Critical Location":
            crit_count += 1

    out_516 = ROOT / "private-data/kh_priority_516.json"
    out_516.write_text(
        json.dumps({"communes": communes, "sa_roles": sa_roles}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"Built {out_516}: {len(communes)} priority communes, {len(sa_roles)} SAs ({crit_count} SA Critical Location)")

    # Tag p516=1 and grade on kh_boundaries.geojson
    gj_path = ROOT / "private-data/kh_boundaries.geojson"
    gj = json.loads(gj_path.read_text(encoding="utf-8"))
    matched = 0
    for f in gj["features"]:
        cc = str(f["properties"].get("code", "")).zfill(6)
        hit = by_code.get(cc)
        if hit:
            f["properties"]["p516"] = 1
            f["properties"]["grade"] = hit["grade"]
            matched += 1
        else:
            f["properties"].pop("p516", None)
            f["properties"].pop("grade", None)
    gj_path.write_text(json.dumps(gj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Tagged {matched}/{len(communes)} priority communes in {gj_path}")


if __name__ == "__main__":
    main()
