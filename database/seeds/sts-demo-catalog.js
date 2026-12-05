const IMAGE_POOLS = {
  'da-lat': [
    ['https://images.unsplash.com/photo-1470770841072-f978cf4d019e?auto=format&fit=crop&w=1600&q=80', 'Đồi núi xanh trong hành trình Đà Lạt'],
    ['https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1600&q=80', 'Không gian thiên nhiên yên bình'],
    ['https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?auto=format&fit=crop&w=1600&q=80', 'Cảnh quan cao nguyên trong chuyến đi'],
  ],
  'da-nang': [
    ['https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=1600&q=80', 'Bãi biển trong hành trình Đà Nẵng'],
    ['https://images.unsplash.com/photo-1528127269322-539801943592?auto=format&fit=crop&w=1600&q=80', 'Cảnh quan miền Trung Việt Nam'],
    ['https://images.unsplash.com/photo-1504457047772-27faf1c00561?auto=format&fit=crop&w=1600&q=80', 'Thành phố biển trong hành trình khám phá'],
  ],
  'phu-quoc': [
    ['https://images.unsplash.com/photo-1510414842594-a61c69b5ae57?auto=format&fit=crop&w=1600&q=80', 'Bờ biển nhiệt đới Phú Quốc'],
    ['https://images.unsplash.com/photo-1540541338287-41700207dee6?auto=format&fit=crop&w=1600&q=80', 'Khu nghỉ dưỡng bên biển'],
    ['https://images.unsplash.com/photo-1500534314209-a25ddb2bd429?auto=format&fit=crop&w=1600&q=80', 'Hoàng hôn trong hành trình biển đảo'],
  ],
  'nha-co-phung-hung': [
    ['https://images.unsplash.com/photo-1528181304800-259b08848526?auto=format&fit=crop&w=1600&q=80', 'Kiến trúc di sản trong hành trình Hội An'],
    ['https://images.unsplash.com/photo-1552465011-b4e21bf6e79a?auto=format&fit=crop&w=1600&q=80', 'Phố cổ và văn hóa địa phương'],
    ['https://images.unsplash.com/photo-1537996194471-e657df975ab4?auto=format&fit=crop&w=1600&q=80', 'Không gian văn hóa Á Đông'],
  ],
  'hoi-quan-phuoc-kien': [
    ['https://images.unsplash.com/photo-1528181304800-259b08848526?auto=format&fit=crop&w=1600&q=80', 'Kiến trúc cổ trong tour văn hóa'],
    ['https://images.unsplash.com/photo-1552465011-b4e21bf6e79a?auto=format&fit=crop&w=1600&q=80', 'Trải nghiệm phố cổ'],
    ['https://images.unsplash.com/photo-1563492065599-3520f775eeed?auto=format&fit=crop&w=1600&q=80', 'Đèn lồng và không gian di sản'],
  ],
  'khu-bao-ton-thien-nhien-pu-luong': [
    ['https://images.unsplash.com/photo-1469474968028-56623f02e42e?auto=format&fit=crop&w=1600&q=80', 'Thiên nhiên xanh trong hành trình Pù Luông'],
    ['https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=1600&q=80', 'Đường trekking giữa núi rừng'],
    ['https://images.unsplash.com/photo-1441974231531-c6227db76b6e?auto=format&fit=crop&w=1600&q=80', 'Rừng xanh và hệ sinh thái tự nhiên'],
  ],
  'thac-gio': [
    ['https://images.unsplash.com/photo-1432405972618-c60b0225b8f9?auto=format&fit=crop&w=1600&q=80', 'Thác nước giữa rừng nguyên sinh'],
    ['https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1600&q=80', 'Cảnh quan thiên nhiên trong chuyến khám phá'],
    ['https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=1600&q=80', 'Cung đường phiêu lưu ngoài trời'],
  ],
  'nui-thien-an': [
    ['https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?auto=format&fit=crop&w=1600&q=80', 'Cảnh núi trong hành trình Thiên Ấn'],
    ['https://images.unsplash.com/photo-1476514525535-07fb3b4ae5f1?auto=format&fit=crop&w=1600&q=80', 'Hành trình khám phá vùng đất mới'],
    ['https://images.unsplash.com/photo-1493246507139-91e8fad9978e?auto=format&fit=crop&w=1600&q=80', 'Bình minh trên vùng cao'],
  ],
};

const COMPANIES = [
  { slug: 'sts-demo-travel-horizon', name: 'STS Demo Travel Horizon', email: 'demo.horizon@sts.local', fullName: 'STS Demo Horizon Admin', description: 'Doanh nghiệp giả lập phục vụ trình diễn tour thiên nhiên và khám phá trong STS.' },
  { slug: 'sts-demo-travel-heritage', name: 'STS Demo Travel Heritage', email: 'demo.heritage@sts.local', fullName: 'STS Demo Heritage Admin', description: 'Doanh nghiệp giả lập phục vụ trình diễn tour văn hóa và di sản trong STS.' },
  { slug: 'sts-demo-travel-escape', name: 'STS Demo Travel Escape', email: 'demo.escape@sts.local', fullName: 'STS Demo Escape Admin', description: 'Doanh nghiệp giả lập phục vụ trình diễn tour biển và nghỉ dưỡng trong STS.' },
];

const TOUR_SPECS = [
  ['sts-demo-travel-heritage','da-lat-garden-day','Đà Lạt vườn hoa và kiến trúc 1 ngày','da-lat','DAY_TOUR',1,'CULTURE',890000,24],
  ['sts-demo-travel-escape','da-lat-wellness-3-days','Đà Lạt nghỉ dưỡng và chăm sóc sức khỏe 3 ngày','da-lat','PACKAGE_TOUR',3,'RELAX',3490000,18],
  ['sts-demo-travel-horizon','da-lat-adventure-5-days','Đà Lạt phiêu lưu cao nguyên 5 ngày','da-lat','PACKAGE_TOUR',5,'ADVENTURE',5990000,16],
  ['sts-demo-travel-heritage','da-nang-city-day','Đà Nẵng văn hóa và ẩm thực 1 ngày','da-nang','DAY_TOUR',1,'CULTURE',790000,28],
  ['sts-demo-travel-escape','da-nang-beach-4-days','Đà Nẵng biển xanh nghỉ dưỡng 4 ngày','da-nang','PACKAGE_TOUR',4,'BEACH',4590000,22],
  ['sts-demo-travel-escape','da-nang-family-3-days','Đà Nẵng linh hoạt cho gia đình 3 ngày','da-nang','CUSTOM_TOUR',3,'RELAX',3790000,14],
  ['sts-demo-travel-horizon','phu-quoc-island-day','Phú Quốc khám phá đảo 1 ngày','phu-quoc','DAY_TOUR',1,'BEACH',1190000,26],
  ['sts-demo-travel-escape','phu-quoc-resort-4-days','Phú Quốc nghỉ dưỡng biển 4 ngày','phu-quoc','PACKAGE_TOUR',4,'RELAX',5490000,20],
  ['sts-demo-travel-horizon','phu-quoc-explore-6-days','Phú Quốc khám phá thiên nhiên 6 ngày','phu-quoc','PACKAGE_TOUR',6,'EXPLORE',7490000,16],
  ['sts-demo-travel-heritage','hoi-an-heritage-day','Hội An di sản và hội quán 1 ngày','hoi-quan-phuoc-kien','DAY_TOUR',1,'CULTURE',690000,25],
  ['sts-demo-travel-heritage','hoi-an-craft-2-days','Hội An làng nghề linh hoạt 2 ngày','nha-co-phung-hung','CUSTOM_TOUR',2,'CULTURE',2290000,18],
  ['sts-demo-travel-horizon','pu-luong-trek-3-days','Pù Luông trekking bản làng 3 ngày','khu-bao-ton-thien-nhien-pu-luong','PACKAGE_TOUR',3,'ADVENTURE',3290000,14],
  ['sts-demo-travel-escape','pu-luong-slow-5-days','Pù Luông sống chậm 5 ngày','khu-bao-ton-thien-nhien-pu-luong','CUSTOM_TOUR',5,'RELAX',5290000,12],
  ['sts-demo-travel-horizon','thac-gio-expedition-7-days','Thác Gió thám hiểm thiên nhiên 7 ngày','thac-gio','PACKAGE_TOUR',7,'ADVENTURE',8990000,12],
  ['sts-demo-travel-heritage','nui-thien-an-2-days','Núi Thiên Ấn văn hóa Quảng Ngãi 2 ngày','nui-thien-an','PACKAGE_TOUR',2,'EXPLORE',2490000,20],
];

const DEPARTURE_DATES = ['2027-02-20', '2027-03-20', '2027-04-17'];

function buildItinerary(title, destinationSlug, durationDays) {
  return Array.from({ length: durationDays }, (_, index) => ({
    dayNumber: index + 1,
    title: index === 0 ? `Khởi hành và làm quen ${title}` : `Trải nghiệm ngày ${index + 1}`,
    description: index === durationDays - 1 && durationDays > 1
      ? 'Tham quan điểm cuối, dùng bữa theo chương trình và trở về an toàn.'
      : `Khám phá các điểm nổi bật tại ${destinationSlug.replaceAll('-', ' ')}, nghỉ ngơi và dùng bữa theo lịch trình.`,
  }));
}

function buildServices(durationDays) {
  return [
    { name: 'Phương tiện theo chương trình', description: 'Di chuyển theo lịch trình công bố.', category: 'TRANSPORTATION', included: true },
    { name: 'Hướng dẫn viên', description: 'Hướng dẫn viên đồng hành theo chương trình.', category: 'TOUR_GUIDE', included: true },
    { name: 'Vé tham quan', description: 'Các vé được ghi rõ trong lịch trình.', category: 'ATTRACTION', included: true },
    { name: durationDays > 1 ? 'Lưu trú tiêu chuẩn' : 'Bữa ăn theo chương trình', description: durationDays > 1 ? 'Phòng tiêu chuẩn theo số đêm của tour.' : 'Bữa ăn được nêu trong lịch trình.', category: durationDays > 1 ? 'HOTEL' : 'RESTAURANT', included: true },
    { name: 'Chi phí cá nhân', description: 'Mua sắm, đồ uống và dịch vụ ngoài chương trình.', category: 'OTHER', included: false },
    { name: 'Nâng hạng dịch vụ', description: 'Phòng riêng hoặc dịch vụ nâng hạng theo yêu cầu.', category: durationDays > 1 ? 'HOTEL' : 'OTHER', included: false },
  ].map((service, index) => ({ ...service, displayOrder: index + 1 }));
}

const TOURS = TOUR_SPECS.map(([companySlug,slug,title,destinationSlug,categoryCode,durationDays,travelStyle,basePrice,capacity]) => ({
  companySlug, slug, title, destinationSlug, categoryCode, durationDays, travelStyle, basePrice, capacity,
  description: `${title} là chương trình demo của STS, được thiết kế với nhịp độ cân bằng và thông tin minh bạch để khách hàng so sánh lựa chọn.`,
  cancellationPolicy: 'Có thể yêu cầu hủy theo điều kiện của đơn vị tổ chức. Tour demo này không đại diện cho chính sách của doanh nghiệp thực tế.',
  images: IMAGE_POOLS[destinationSlug].map(([url, altText], index) => ({ url, altText, isPrimary: index === 0, sortOrder: index })),
  itinerary: buildItinerary(title, destinationSlug, durationDays),
  services: buildServices(durationDays),
  departures: DEPARTURE_DATES.map((date, index) => ({ date, price: basePrice + index * 200000, capacity })),
}));

module.exports = { COMPANIES, TOURS, DEPARTURE_DATES };
