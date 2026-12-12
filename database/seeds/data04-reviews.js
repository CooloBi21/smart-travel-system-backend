const positive = [
  'Lịch trình cân đối, có đủ thời gian tham quan và nghỉ ngơi.',
  'Hướng dẫn viên nhiệt tình, giới thiệu địa phương dễ hiểu.',
  'Xe sạch sẽ, tài xế lái cẩn thận và các điểm đón rõ ràng.',
  'Nơi nghỉ thuận tiện, phòng gọn gàng và nhân viên hỗ trợ tốt.',
  'Các bữa ăn hợp khẩu vị và được sắp xếp đúng giờ.',
  'Chi phí phù hợp với những dịch vụ đã được thông báo.',
  'Đoàn di chuyển đúng giờ, các điểm tham quan không quá vội.',
  'Nhân viên tư vấn giải đáp rõ các câu hỏi trước chuyến đi.',
  'Thời gian tự do hợp lý, nhóm có thể khám phá thêm địa phương.',
  'Việc sắp xếp vé tham quan nhanh, đoàn không phải chờ lâu.',
  'Điểm đón dễ tìm, thông tin trước chuyến đi đầy đủ.',
];
const neutral = [
  'Lịch trình đủ các điểm dự kiến nhưng thời gian nghỉ hơi ngắn.',
  'Hướng dẫn viên thân thiện, tuy nhiên phần giới thiệu còn ít thông tin.',
  'Xe sạch nhưng khoảng cách giữa các ghế hơi chật.',
  'Nơi nghỉ thuận tiện, dù phòng cách âm chưa tốt.',
  'Bữa ăn đúng giờ nhưng lựa chọn món chưa đa dạng.',
  'Giá phù hợp, song một số khoản phát sinh cần được giải thích rõ hơn.',
  'Các điểm tham quan đẹp nhưng đoàn phải chờ khá lâu ở một điểm.',
  'Nhân viên hỗ trợ tốt, dù phản hồi trước chuyến đi còn chậm.',
  'Chuyến đi nhìn chung ổn nhưng thời gian tự do hơi ít.',
  'Thông tin điểm đón chính xác, tuy nhiên giờ khởi hành thay đổi một lần.',
  'Dịch vụ đáp ứng cơ bản, phần tổ chức bữa trưa có thể cải thiện.',
];
const negative = [
  'Lịch trình quá gấp, đoàn không có đủ thời gian tại các điểm chính.',
  'Hướng dẫn viên cung cấp ít thông tin và khó liên hệ khi cần hỗ trợ.',
  'Xe đến muộn và điều hòa hoạt động không ổn định trong chuyến đi.',
  'Phòng nghỉ chưa được chuẩn bị đúng giờ và vệ sinh chưa đạt kỳ vọng.',
  'Bữa ăn phục vụ chậm và khác với thông tin đã giới thiệu.',
  'Chi phí phát sinh không được thông báo rõ trước khi khởi hành.',
  'Đoàn chờ lâu tại điểm đón nhưng không nhận được cập nhật kịp thời.',
  'Một điểm tham quan bị bỏ qua mà không có phương án thay thế rõ ràng.',
  'Nhân viên phản hồi chậm khi nhóm đề nghị hỗ trợ về nơi nghỉ.',
  'Thời gian di chuyển kéo dài và lịch trình thực tế thiếu nhất quán.',
  'Dịch vụ chưa tương xứng với giá; thông tin về vé vào cửa gây hiểu nhầm.',
];
function reviewFor(index) {
  const group=(index-1)%5, ordinal=Math.floor((index-1)/5);
  const list=group<3?positive:group===3?neutral:negative;
  const ending=(group<3?[
    [' Tôi ghi nhận trải nghiệm này trong chuyến đi.',' Đây là nhận xét của tôi sau khi kết thúc hành trình.'],
    [' Gia đình tôi hài lòng với cách sắp xếp này.',' Nhóm chúng tôi đánh giá cao sự chuẩn bị của đoàn.'],
    [' Nhìn chung, tôi có một chuyến đi thoải mái.',' Đây là điểm khiến tôi hài lòng trong hành trình.'],
  ][group]:[' Tôi ghi nhận trải nghiệm này trong chuyến đi.',' Đây là nhận xét của tôi sau khi kết thúc hành trình.'])[ordinal<11?0:1];
  return {rating:group===0?5:group<3?4:group===3?3:ordinal%2?1:2,comment:`[Mô phỏng DATA-04] ${list[ordinal%11]}${ending}`};
}
module.exports={reviewFor};
