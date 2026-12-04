// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Mechanism} from "../Mechanism.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes calldata) external;
    function expectEmit(bool, bool, bool, bool) external;
}

contract MechanismTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Mechanism m;
    address seller = address(0x5e11);
    address buyer = address(0xb0b);
    bytes32 sSalt = keccak256("seller salt");
    bytes32 bSalt = keccak256("buyer salt");
    uint256 id;
    Mechanism.Offer[] none;

    function setUp() public {
        m = new Mechanism();
        id = m.create(seller, buyer, Mechanism.Rules(5, 100, 400, 20));
        vm.prank(seller);
        m.commit(id, keccak256(abi.encodePacked(uint256(150), sSalt)));
        vm.prank(buyer);
        m.commit(id, keccak256(abi.encodePacked(uint256(300), bSalt)));
    }

    function test_fullFlow() public {
        m.settle(id, true, 220, "A", "B", none);
        vm.prank(seller);
        m.reveal(id, 150, sSalt);
        vm.prank(buyer);
        m.reveal(id, 300, bSalt);
        Mechanism.Negotiation memory n = m.get(id);
        require(n.settled && n.deal && n.price == 220 && n.sellerGrade == "A" && n.buyerGrade == "B", "outcome");
        require(n.sellerRevealed && n.buyerRevealed && n.sellerValue == 150 && n.buyerValue == 300, "reveals");
    }

    function test_wrongRevealFails() public {
        m.settle(id, false, 0, "C", "C", none);
        vm.prank(seller);
        vm.expectRevert(bytes("bad reveal"));
        m.reveal(id, 151, sSalt);
    }

    function test_noRevealBeforeSettle() public {
        vm.prank(seller);
        vm.expectRevert(bytes("not settled"));
        m.reveal(id, 150, sSalt);
    }

    function test_onlyRefereeSettles() public {
        vm.prank(buyer);
        vm.expectRevert(bytes("not referee"));
        m.settle(id, true, 220, "A", "A", none);
    }

    function test_priceMustFollowRules() public {
        vm.expectRevert(bytes("price out of range"));
        m.settle(id, true, 500, "A", "A", none);
    }

    function test_cannotRecommit() public {
        vm.prank(seller);
        vm.expectRevert(bytes("committed"));
        m.commit(id, bytes32(uint256(1)));
    }

    function test_outsiderCannotCommit() public {
        uint256 id2 = m.create(seller, buyer, Mechanism.Rules(3, 0, 10, 1));
        vm.expectRevert(bytes("not a party"));
        m.commit(id2, bytes32(uint256(1)));
    }

    function test_refereeCommitsForStandIn() public {
        uint256 id2 = m.create(seller, buyer, Mechanism.Rules(3, 0, 500, 10));
        m.commitFor(id2, buyer, bytes32(uint256(7)));
        require(m.get(id2).buyerCommit == bytes32(uint256(7)), "stored");
        vm.prank(seller);
        vm.expectRevert(bytes("not referee"));
        m.commitFor(id2, seller, bytes32(uint256(8)));
    }

    function test_openSealsBothInOneCall() public {
        uint256 id2 = m.open(seller, buyer, Mechanism.Rules(3, 0, 500, 10), bytes32(uint256(1)), bytes32(uint256(2)));
        Mechanism.Negotiation memory n = m.get(id2);
        require(n.referee == address(this) && n.sellerCommit == bytes32(uint256(1)) && n.buyerCommit == bytes32(uint256(2)), "open");
    }

    event Bid(uint256 indexed id, uint8 round, address indexed bidder, uint256 price);

    function test_settleLogsEveryBid() public {
        Mechanism.Offer[] memory bids = new Mechanism.Offer[](2);
        bids[0] = Mechanism.Offer(1, buyer, 180);
        bids[1] = Mechanism.Offer(2, buyer, 220);
        vm.expectEmit(true, true, false, true);
        emit Bid(id, 1, buyer, 180);
        vm.expectEmit(true, true, false, true);
        emit Bid(id, 2, buyer, 220);
        m.settle(id, true, 220, "A", "B", bids);
    }

    function test_dealMintsContractNft() public {
        m.settle(id, true, 220, "A", "B", none);
        require(m.ownerOf(id) == seller && m.balanceOf(seller) == 1, "minted to seller");
        string memory uri = m.tokenURI(id);
        require(bytes(uri).length > 100, "uri");
        require(keccak256(bytes(_slice(uri, 0, 27))) == keccak256("data:application/json;utf8,"), "data uri");
        vm.prank(seller);
        m.transferFrom(seller, buyer, id);
        require(m.ownerOf(id) == buyer, "transfer");
    }

    function test_noDealNoNft() public {
        m.settle(id, false, 0, "C", "C", none);
        require(m.balanceOf(seller) == 0, "no mint");
        vm.expectRevert(bytes("no token"));
        m.ownerOf(id);
    }

    function _slice(string memory s, uint256 a, uint256 b) private pure returns (string memory) {
        bytes memory r = new bytes(b - a);
        for (uint256 i; i < r.length; i++) r[i] = bytes(s)[a + i];
        return string(r);
    }

    event RevenueReported(uint256 indexed id, uint256 amount, uint256 sellerShare, uint256 buyerShare);

    function test_mockRevenueSplit() public {
        m.settle(id, true, 220, "A", "B", none);
        vm.expectEmit(true, false, false, true);
        emit RevenueReported(id, 1000, 220, 780);
        m.reportRevenue(id, 1000);
        vm.expectEmit(true, false, false, true);
        emit RevenueReported(id, 100, 100, 0);
        m.reportRevenue(id, 100);
        vm.prank(seller);
        vm.expectRevert(bytes("not referee"));
        m.reportRevenue(id, 1);
    }

    function test_noRevenueWithoutDeal() public {
        m.settle(id, false, 0, "C", "C", none);
        vm.expectRevert(bytes("no deal"));
        m.reportRevenue(id, 1000);
    }
}
